"""提供连接真实数据库的集成测试 fixture 与进程内替身。

所有 fixture 名称均以 `db_` 为前缀，避免覆盖同目录无库用例的占位配置。
"""

import os
import socket
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, replace

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncSession,
    async_sessionmaker,
)

from knowledge_server.app import build_app
from knowledge_server.container import Container
from knowledge_server.deps import get_session, get_sync_sessions
from knowledge_server.settings import Settings
from lib.config import load_settings
from lib.db import run_after_commit_hooks
from lib.objectstore import PresignedPost, UploadLimits
from lib.testing import InMemoryCache

HeaderFactory = Callable[..., dict[str, str]]
SessionMaker = async_sessionmaker[AsyncSession]

CONNECT_PROBE_TIMEOUT_S = 2  # 服务连通性探测超时秒数
REQUEST_TIMEOUT_S = 30  # 测试客户端请求超时秒数


def _reachable(host: str, port: int) -> bool:
    """探测目标地址与端口是否可连接。Args: host, port。"""
    try:
        with socket.create_connection(
            (host, port), timeout=CONNECT_PROBE_TIMEOUT_S
        ):
            return True
    except OSError:
        return False


def _session_override(
    maker: SessionMaker,
) -> Callable[[], AsyncIterator[AsyncSession]]:
    """生成按请求隔离并支持回滚的数据库会话覆盖函数。Args: maker。"""

    async def override() -> AsyncIterator[AsyncSession]:
        """为单次请求提供受控生命周期的异步数据库会话。"""
        async with maker() as opened:
            try:
                yield opened
            except Exception:
                await opened.rollback()
                raise
            else:
                await opened.commit()
                await run_after_commit_hooks(opened)

    return override


class _NoStore:
    """提供不访问外部网络的内存对象存储替身。"""

    def __init__(self) -> None:
        """初始化内存对象表及操作记录。"""
        self.objects: dict[str, bytes] = {}
        self.deleted: list[str] = []
        self.signed: list[str] = []

    async def presign_post(
        self,
        key: str,
        *,
        content_type: str,
        limits: UploadLimits,
        ttl_s: int,
    ) -> PresignedPost:
        """生成预置测试对象的直传凭证。

        Args: key, content_type, limits, ttl_s。
        """
        del content_type, limits
        self.signed.append(key)
        self.objects[key] = "# 标题\n正文".encode()
        return PresignedPost(
            url="http://objectstore/ci-bucket",
            fields={"key": key},
            key=key,
            expires_seconds=ttl_s,
        )

    async def get_bytes(self, key: str) -> bytes:
        """读取指定键对应的内存字节内容。Args: key。"""
        return self.objects.get(key, b"")

    async def copy(self, source_key: str, target_key: str) -> None:
        """将源键内容复制到目标键。Args: source_key, target_key。"""
        self.objects[target_key] = self.objects.get(source_key, b"")

    async def delete(self, key: str) -> None:
        """删除指定键并记录删除操作。Args: key。"""
        self.deleted.append(key)
        self.objects.pop(key, None)

    async def delete_prefix(self, prefix: str) -> int:
        """删除指定前缀下的全部对象并记录操作。Args: prefix。"""
        hit = [one for one in self.objects if one.startswith(prefix)]
        for one in hit:
            del self.objects[one]
        self.deleted.extend(hit)
        return len(hit)


class _NoStream:
    """提供不访问外部网络的消息流替身并记录已发送消息。"""

    def __init__(self) -> None:
        """初始化已发送消息列表。"""
        self.sent: list[dict[str, str]] = []

    async def publish(self, stream: str, fields: dict[str, str]) -> str:
        """记录待发布的消息字段并返回固定消息标识。Args: stream, fields。"""
        del stream
        self.sent.append(dict(fields))
        return "1-0"


def _wire(application: FastAPI, connection: AsyncConnection) -> SessionMaker:
    """将应用依赖绑定到测试连接与进程内替身。Args: application, connection。"""
    built: Container = application.state.container
    maker = async_sessionmaker(
        bind=connection,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    application.dependency_overrides[get_session] = _session_override(maker)
    application.dependency_overrides[get_sync_sessions] = lambda: (
        lambda: CommittingSession(maker)
    )
    application.state.container = replace(
        built,
        idempotency=replace(built.idempotency, cache=InMemoryCache()),
        objectstore=_NoStore(),  # pyright: ignore[reportArgumentType]
        stream=_NoStream(),  # pyright: ignore[reportArgumentType]
    )
    return maker


@pytest.fixture
def db_settings(settings: Settings) -> Settings:
    """提供真实数据库配置并复用边缘鉴权密钥。Args: settings。"""
    try:
        loaded = load_settings(Settings)
    except Exception as error:
        pytest.skip(f"知识库模块配置不完整：{error}")
    return loaded.model_copy(
        update={
            "edge_signing_secret": settings.edge_signing_secret,
            "edge_service_key": settings.edge_service_key,
        }
    )


@pytest.fixture
def redis_settings(settings: Settings) -> Settings:
    """提供连接测试 Redis 的配置。Args: settings。"""
    host = os.environ.get("KNOWLEDGE_REDIS_HOST", "")
    port = int(os.environ.get("KNOWLEDGE_REDIS_PORT", "6379"))
    if not host or not _reachable(host, port):
        pytest.skip("本机连不到测试 Redis")
    return settings.model_copy(update={"redis_host": host, "redis_port": port})


@dataclass(frozen=True)
class DbStack:
    """封装集成测试使用的应用实例、客户端与会话工厂。"""

    client: httpx.AsyncClient
    app: FastAPI
    sessions: SessionMaker


@pytest.fixture
async def db_stack(
    db_settings: Settings, sign: HeaderFactory
) -> AsyncIterator[DbStack]:
    """提供按用例回滚事务的整装应用与客户端。Args: db_settings, sign。"""
    if not _reachable(db_settings.postgres_host, db_settings.postgres_port):
        pytest.skip("本机连不到 Postgres")
    application = build_app(db_settings)
    database = application.state.container.database
    connection = await database.engine.connect()
    transaction = await connection.begin()
    maker = _wire(application, connection)
    transport = httpx.ASGITransport(app=application)
    async with httpx.AsyncClient(
        transport=transport,
        base_url="http://knowledge-test",
        timeout=REQUEST_TIMEOUT_S,
    ) as client:
        client.headers.update(sign())
        yield DbStack(client=client, app=application, sessions=maker)
    await transaction.rollback()
    await connection.close()
    await database.dispose()


@pytest.fixture
async def db_client(db_stack: DbStack) -> httpx.AsyncClient:
    """提供绑定测试事务的异步 HTTP 客户端。Args: db_stack。"""
    return db_stack.client


class CommittingSession:
    """提供退出时自动提交或异常回滚的异步会话上下文管理器。"""

    def __init__(self, maker: SessionMaker) -> None:
        """初始化会话上下文管理器。Args: maker。"""
        self._maker = maker
        self._opened: AsyncSession | None = None

    async def __aenter__(self) -> AsyncSession:
        """打开并返回新的异步会话。"""
        opened = self._maker()
        self._opened = opened
        return opened

    async def __aexit__(self, kind: object, *_rest: object) -> None:
        """按执行结果提交或回滚并关闭会话。Args: kind, _rest。"""
        opened = self._opened
        if opened is None:  # pragma: no cover - 进得来就一定开过
            return
        try:
            if kind is None:
                await opened.commit()
                await run_after_commit_hooks(opened)
            else:
                await opened.rollback()
        except BaseException:
            await opened.rollback()
            raise
        finally:
            await opened.close()


@pytest.fixture
def db_sessions(
    db_stack: DbStack,
) -> Callable[[], CommittingSession]:
    """提供创建独立提交会话的工厂函数。Args: db_stack。"""

    def make() -> CommittingSession:
        """创建一个新的提交会话上下文管理器。"""
        return CommittingSession(db_stack.sessions)

    return make


@pytest.fixture
async def db_dimensions(db_stack: DbStack) -> int:
    """读取当前测试库 pgvector 列的实际宽度。Args: db_stack。"""
    async with db_stack.sessions() as session:
        width = await session.scalar(text("""
            SELECT atttypmod FROM pg_attribute
            WHERE attrelid = 'knowledge.kb_chunk_embeddings'::regclass
              AND attname = 'embedding' AND NOT attisdropped
        """))
    assert isinstance(width, int)
    assert width > 0
    return width

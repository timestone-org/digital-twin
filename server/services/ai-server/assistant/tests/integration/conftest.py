"""提供基于真实数据库与事务回滚的助手集成测试 fixture。"""

import socket
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, replace

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncSession,
    async_sessionmaker,
)

from ai_assistant.app import build_app
from ai_assistant.container import Container
from ai_assistant.deps import get_session
from ai_assistant.settings import Settings
from ai_server import app as unified
from ai_server import catalog_deps
from ai_server.settings import Settings as AISettings
from integration.catalog_support import AppContext
from lib.config import load_settings
from lib.db import run_after_commit_hooks
from lib.testing import InMemoryCache

HeaderFactory = Callable[..., dict[str, str]]
SessionMaker = async_sessionmaker[AsyncSession]

CONNECT_PROBE_TIMEOUT_S = 2  # 数据库连通性探测超时秒数
REQUEST_TIMEOUT_S = 30  # 测试 HTTP 请求超时秒数


def _reachable(host: str, port: int) -> bool:
    """探测目标主机端口是否可连通。Args: host, port。"""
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
    """构造请求级数据库会话依赖覆盖函数。Args: maker。"""

    async def override() -> AsyncIterator[AsyncSession]:
        """提供带提交与回滚语义的请求级会话。"""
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


def _wire(
    application: FastAPI, connection: AsyncConnection
) -> async_sessionmaker[AsyncSession]:
    """将应用数据库会话与幂等缓存替换为测试替身。

    Args: application, connection。
    """
    built: Container = application.state.container
    maker = async_sessionmaker(
        bind=connection,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    application.dependency_overrides[get_session] = _session_override(maker)
    application.state.container = replace(
        built,
        idempotency=replace(built.idempotency, cache=InMemoryCache()),
    )
    return maker


@pytest.fixture
def db_settings(settings: Settings) -> Settings:
    """加载用于真实数据库测试的应用配置。Args: settings。"""
    try:
        loaded = load_settings(Settings)
    except Exception as error:
        pytest.skip(f"助手模块配置不完整：{error}")
    return loaded.model_copy(
        update={
            "edge_signing_secret": settings.edge_signing_secret,
            "edge_service_key": settings.edge_service_key,
        }
    )


@dataclass(frozen=True)
class DbStack:
    """封装集成测试中的整装应用、客户端与会话工厂。"""

    client: httpx.AsyncClient
    app: FastAPI
    sessions: async_sessionmaker[AsyncSession]


@pytest.fixture
async def db_stack(
    db_settings: Settings, sign: HeaderFactory
) -> AsyncIterator[DbStack]:
    """提供运行于独立回滚事务中的测试应用与客户端。

    Args: db_settings, sign。
    """
    if not _reachable(db_settings.postgres_host, db_settings.postgres_port):
        pytest.skip("本机连不到 Postgres")
    application = build_app(db_settings)
    container = application.state.container
    assert isinstance(container, Container)
    database = container.database
    connection = await database.engine.connect()
    transaction = await connection.begin()
    maker = _wire(application, connection)
    transport = httpx.ASGITransport(app=application)
    async with httpx.AsyncClient(
        transport=transport,
        base_url="http://assistant-test",
        timeout=REQUEST_TIMEOUT_S,
    ) as client:
        client.headers.update(sign())
        yield DbStack(client=client, app=application, sessions=maker)
    await container.attachments.close()
    await transaction.rollback()
    await connection.close()
    await database.dispose()


@pytest.fixture
async def db_client(db_stack: DbStack) -> httpx.AsyncClient:
    """返回集成测试应用的 HTTP 客户端。Args: db_stack。"""
    return db_stack.client


@pytest.fixture
async def app_context(
    db_settings: Settings, sign: HeaderFactory
) -> AsyncIterator[AppContext]:
    """提供统一入口模型目录集成测试上下文。Args: db_settings, sign。"""
    app = unified.build_app(
        AISettings(knowledge_enabled=False, llm_provider_secret=None),
        assistant=db_settings,
        knowledge=None,
    )
    catalog = app.state.catalog_container
    app.state.catalog_container = replace(
        catalog, idempotency=replace(catalog.idempotency, cache=InMemoryCache())
    )
    async with catalog.database.engine.connect() as connection:
        tx = await connection.begin()
        maker = async_sessionmaker(
            bind=connection,
            expire_on_commit=False,
            join_transaction_mode="create_savepoint",
        )
        app.dependency_overrides[catalog_deps.get_session] = _session_override(
            maker
        )
        async with (
            maker() as session,
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://ai-test",
                headers=sign(("llm:view", "llm:manage")),
            ) as client,
        ):
            yield AppContext(client, app, session, maker)
        await tx.rollback()
    await app.state.assistant_container.attachments.close()
    await catalog.cache.close()
    await catalog.database.dispose()

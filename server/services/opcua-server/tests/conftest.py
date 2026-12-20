"""提供 opcua-server 集成与契约测试共用的全局 fixture。"""

import os
import secrets
import socket
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import replace
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text

from lib.auth import (
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
)
from lib.config import load_settings
from lib.db import Database, PoolProfile
from lib.logging import configure_logging
from lib.testing import InMemoryCache
from lib.utils.timeutils import utcnow
from opcua_server.app import build_app
from opcua_server.container import Container
from opcua_server.settings import Settings

HEADER_TTL_S = 300  # 测试签名身份头有效期（秒）

HeaderFactory = Callable[..., dict[str, str]]


def _reachable(host: str, port: int) -> bool:
    """探测目标主机和端口是否可达。Args: host, port。"""
    try:
        with socket.create_connection((host, port), timeout=2):
            return True
    except OSError:
        return False


_WINDOW_ATTEMPTS = 200  # 空闲端口窗口最大探测次数
_WINDOW_LOW = 20000  # 测试端口窗口下界
_WINDOW_HIGH = 29999  # 测试端口窗口上界


def _free_window(size: int) -> str:
    """查找并返回一段连续空闲端口范围字符串。Args: size。"""
    span = _WINDOW_HIGH - _WINDOW_LOW + 1 - size
    for _ in range(_WINDOW_ATTEMPTS):
        low = _WINDOW_LOW + secrets.randbelow(span)
        if all(_is_free(low + step) for step in range(size)):
            return f"{low}-{low + size - 1}"
    raise RuntimeError(f"找不到 {size} 个连续空闲端口")


def _is_free(port: int) -> bool:
    """判断本机指定端口当前是否可用。Args: port。"""
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


@pytest.fixture(scope="session")
def settings() -> Settings:
    """加载测试服务配置并分配连续空闲端口池。"""
    try:
        loaded = load_settings(Settings)
    except Exception as error:
        pytest.skip(f"opcua-server 配置不完整：{error}")
    return loaded.model_copy(
        update={"port_pool": _free_window(loaded.max_instances)}
    )


@pytest.fixture(scope="session", autouse=True)
def _logging() -> None:
    """配置测试会话的结构化日志输出级别。"""
    configure_logging(
        service="opcua-server",
        role="test",
        instance="test",
        level="ERROR",
        log_format="json",
    )


@pytest.fixture(scope="session")
def postgres_available(settings: Settings) -> bool:
    """检查当前环境是否可连接测试数据库。Args: settings。"""
    if os.getenv("OPCUA_TEST_SKIP_DB") == "true":
        return False
    return _reachable(settings.postgres_host, settings.postgres_port)


@pytest.fixture
async def app(
    settings: Settings, postgres_available: bool
) -> AsyncIterator[httpx.ASGITransport]:
    """构建可供 HTTP 测试调用的服务应用传输层。

    Args: settings, postgres_available。
    """
    if not postgres_available:
        pytest.skip("本机连不到 Postgres")
    application = build_app(settings)
    built: Container = application.state.container
    application.state.container = _with_fake_cache(_with_stubbed_hub(built))
    yield httpx.ASGITransport(app=application)
    await built.supervisor.stop_all()
    await built.database.dispose()
    await built.cache.close()


def _with_stubbed_hub(built: Container) -> Container:
    """为容器中的实时推送客户端注入模拟响应传输。Args: built。"""
    built.realtime._transport = httpx.MockTransport(  # type: ignore[attr-defined]  # 测试注入
        lambda _request: httpx.Response(200, json={"data": {"seq": 1}})
    )
    return built


def _with_fake_cache(built: Container) -> Container:
    """用测试缓存替换容器中的缓存依赖。Args: built。"""
    cache = InMemoryCache()
    return Container(
        settings=built.settings,
        database=built.database,
        cache=cache,
        supervisor=built.supervisor,
        instances=built.instances,
        nodes=built.nodes,
        node_batch=built.node_batch,
        security=built.security,
        idempotency=replace(built.idempotency, cache=cache),
        realtime=built.realtime,
        values=built.values,
        reconciler=built.reconciler,
    )


@pytest.fixture
async def client(
    app: httpx.ASGITransport,
) -> AsyncIterator[httpx.AsyncClient]:
    """提供指向测试应用且默认不带身份头的异步 HTTP 客户端。Args: app。"""
    async with httpx.AsyncClient(
        transport=app, base_url="http://opcua-test", timeout=30
    ) as http_client:
        yield http_client


@pytest.fixture
async def database(
    settings: Settings, postgres_available: bool
) -> AsyncIterator[Database]:
    """提供直连测试库的数据库句柄。Args: settings, postgres_available。"""
    if not postgres_available:
        pytest.skip("本机连不到 Postgres")
    opened = Database(
        dsn=settings.dsn(),
        profile=PoolProfile(),
        search_path=settings.postgres_schema,
    )
    yield opened
    await opened.dispose()


@pytest.fixture
def clear_instances(database: Database) -> Callable[[], Awaitable[None]]:
    """提供清理已提交实例配置的操作。Args: database。"""

    async def clear() -> None:
        """删除全部已提交的测试实例记录。"""
        async with database.session() as session:
            await session.execute(text("DELETE FROM opcua_instances"))

    return clear


@pytest.fixture
async def clean_tables(
    clear_instances: Callable[[], Awaitable[None]],
) -> AsyncIterator[None]:
    """用例结束后清理服务已提交的实例配置。Args: clear_instances。"""
    yield
    await clear_instances()


@pytest.fixture
def sign_headers(settings: Settings) -> HeaderFactory:
    """提供生成合法签名身份头的工厂函数。Args: settings。"""

    def factory(*codes: str, user_id: UUID | None = None) -> dict[str, str]:
        """构造包含指定权限码和主体标识的签名身份头。Args: codes, user_id。"""
        subject = str(user_id or uuid4())
        role = encode_identity("tester")
        permissions = encode_permissions(codes)
        expires_at = int(utcnow().timestamp()) + HEADER_TTL_S
        signature = sign_context(
            settings.edge_signing_secret.get_secret_value(),
            SignedContext(
                user_id=subject,
                role=role,
                permissions_b64=permissions,
                expires_at=expires_at,
            ),
        )
        return {
            "X-Auth-User-Id": subject,
            "X-Auth-Username": encode_identity("tester"),
            "X-Auth-Role": role,
            "X-Auth-Permissions": permissions,
            "X-Auth-Exp": str(expires_at),
            "X-Auth-Sig": signature,
        }

    return factory


@pytest.fixture
def free_port() -> Iterator[int]:
    """分配一个当前空闲的本机端口号。"""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        yield int(probe.getsockname()[1])

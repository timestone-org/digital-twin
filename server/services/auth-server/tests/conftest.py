"""提供 auth-server 测试套件的全局 fixture。"""

import os
import socket
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from auth_server.app import build_app
from auth_server.container import Container, build_container
from auth_server.settings import Settings
from lib.config import load_settings
from lib.db import run_after_commit_hooks
from lib.logging import configure_logging
from lib.testing import InMemoryCache


def _reachable(host: str, port: int) -> bool:
    """检测目标主机与端口是否可建立网络连接。

    Args: host, port。
    """
    try:
        with socket.create_connection((host, port), timeout=2):
            return True
    except OSError:
        return False


@pytest.fixture(scope="session")
def settings() -> Settings:
    """装载测试配置，配置不完整时跳过依赖数据库的用例。"""
    try:
        return load_settings(Settings)
    except Exception as error:
        pytest.skip(f"auth-server 配置不完整：{error}")


@pytest.fixture(scope="session", autouse=True)
def _logging() -> None:
    """初始化测试环境的日志输出配置。"""
    configure_logging(
        service="auth-server",
        role="test",
        instance="test",
        level="ERROR",
        log_format="json",
    )


@pytest.fixture(scope="session")
def postgres_available(settings: Settings) -> bool:
    """判断测试数据库是否可用。

    Args: settings。
    """
    if os.getenv("AUTH_TEST_SKIP_DB") == "true":
        return False
    return _reachable(settings.postgres_host, settings.postgres_port)


@pytest.fixture
def _database_required(postgres_available: bool) -> None:
    """在数据库不可用时跳过依赖真实数据库的用例。

    Args: postgres_available。
    """
    if not postgres_available:
        pytest.skip("本机连不到测试 Postgres")


@pytest.fixture
async def container(settings: Settings) -> AsyncIterator[Container]:
    """构造并回收测试用的服务依赖容器。

    Args: settings。
    """
    built = build_container(settings)
    patched = Container(
        settings=built.settings,
        database=built.database,
        cache=built.cache,
        hasher=built.hasher,
        tokens=built.tokens,
        api_keys=built.api_keys,
        auth=built.auth,
        verify=built.verify,
        rules=built.rules,
    )
    yield patched
    await built.database.dispose()
    await built.cache.close()


@pytest.fixture
async def app_client(
    settings: Settings,
    _database_required: None,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[httpx.AsyncClient]:
    """提供单用例事务隔离的异步测试客户端。

    Args: settings, _database_required, monkeypatch。
    """
    application = build_app(settings)
    built: Container = application.state.container
    swapped = _with_test_doubles(built)
    application.state.container = swapped

    connection = await swapped.database.engine.connect()
    transaction = await connection.begin()
    maker = async_sessionmaker(
        bind=connection,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )

    @asynccontextmanager
    async def scoped_session() -> AsyncIterator[AsyncSession]:
        """提供单次请求作用域的异步数据库会话。"""
        async with maker() as session:
            try:
                yield session
            except Exception:
                await session.rollback()
                raise
            else:
                await session.commit()
                await run_after_commit_hooks(session)

    monkeypatch.setattr(swapped.database, "session", scoped_session)
    transport = httpx.ASGITransport(app=application)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://auth-test", timeout=30
    ) as client:
        client.headers["X-Service-Key"] = (
            settings.edge_service_key.get_secret_value()
        )
        yield client

    await transaction.rollback()
    await connection.close()
    await built.database.dispose()
    await built.cache.close()


def _with_test_doubles(built: Container) -> Container:
    """构造使用测试缓存替身的服务依赖容器。

    Args: built。
    """
    cache = InMemoryCache()
    tokens = built.tokens.__class__(
        codec=built.tokens.codec,
        cache=cache,
        access_ttl_s=built.tokens.access_ttl_s,
        refresh_ttl_s=built.tokens.refresh_ttl_s,
    )
    api_keys = built.api_keys.__class__(
        hasher=built.api_keys.hasher,
        cache=cache,
        clock=built.api_keys.clock,
        verify_cache_ttl_s=built.api_keys.verify_cache_ttl_s,
        touch_interval_s=built.api_keys.touch_interval_s,
    )
    auth = built.auth.__class__(
        tokens=tokens,
        api_keys=api_keys,
        hasher=built.auth.hasher,
        login_limiter=_relimit(built.auth.login_limiter, cache),
        account_login_limiter=_relimit(built.auth.account_login_limiter, cache),
        signup_limiter=_relimit(built.auth.signup_limiter, cache),
        signup_enabled=built.auth.signup_enabled,
        signup_default_role=built.auth.signup_default_role,
        clock=built.auth.clock,
    )
    verify = built.verify.__class__(
        tokens=tokens,
        api_keys=api_keys,
        rules=built.rules,
        signing_secret=built.verify.signing_secret,
        header_ttl_s=built.verify.header_ttl_s,
        clock=built.verify.clock,
    )
    return Container(
        settings=built.settings,
        database=built.database,
        cache=built.cache,
        hasher=built.hasher,
        tokens=tokens,
        api_keys=api_keys,
        auth=auth,
        verify=verify,
        rules=built.rules,
    )


def _relimit(limiter: object, cache: InMemoryCache) -> object:
    """返回绑定新缓存实例的限流器副本。

    Args: limiter, cache。
    """
    return limiter.__class__(
        cache=cache,
        namespace=limiter.namespace,
        limit=limiter.limit,
        window_s=limiter.window_s,
        message=limiter.message,
    )

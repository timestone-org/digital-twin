"""realtime-hub 测试全局夹具，提供数据库、应用实例、令牌签发与假依赖。"""

import dataclasses
import os
import socket
from collections.abc import AsyncIterator, Callable
from datetime import timedelta

import httpx
import pytest
from fastapi import FastAPI
from realtime_hub.app import build_app
from realtime_hub.apps.channel.crud import TopicCrud
from realtime_hub.apps.channel.services import (
    AnonymousQuota,
    PublicAccess,
    SessionDeps,
    SessionService,
    TopicRegistry,
)
from realtime_hub.container import Container
from realtime_hub.settings import Settings
from sqlalchemy import text

from lib.auth import JwtCodec
from lib.config import load_settings
from lib.db import Database, PoolProfile
from lib.logging import configure_logging
from lib.utils.timeutils import utcnow

TABLES = ("subscription", "public_grant", "topic_declaration")  # 需清理的表名
TOKEN_TTL_S = 900  # 测试令牌默认有效期秒数

TokenFactory = Callable[..., str]

# 假权限码集合
KNOWN_CODES = frozenset({"opcua:view", "opcua:operate", "opcua:manage"})


class FakeCatalog:
    """固定答案的权限码目录替身。"""

    async def known_codes(self) -> frozenset[str]:
        """返回预置的已知权限码集合。"""
        return KNOWN_CODES


class FakeUserCodes:
    """按用户返回预置权限码或模拟错误的替身。"""

    def __init__(self) -> None:
        """初始化用户权限映射与注入错误字段。"""
        self.granted: dict[str, frozenset[str]] = {}
        self.error: Exception | None = None

    def grant(self, subject: str, codes: frozenset[str]) -> None:
        """登记指定用户持有的权限码集合。Args: subject, codes。"""
        self.granted[subject] = codes

    async def codes_of(self, user_id: object) -> frozenset[str]:
        """查询指定用户的权限码或抛出注入异常。Args: user_id。"""
        if self.error is not None:
            raise self.error
        return self.granted.get(str(user_id), frozenset())


def _reachable(host: str, port: int) -> bool:
    """探测目标主机端口是否可达。Args: host, port。"""
    try:
        with socket.create_connection((host, port), timeout=2):
            return True
    except OSError:
        return False


@pytest.fixture(scope="session")
def settings() -> Settings:
    """装载测试配置，缺失时跳过用例。"""
    try:
        return load_settings(Settings)
    except Exception as error:
        pytest.skip(f"realtime-hub 配置不完整：{error}")


@pytest.fixture(scope="session", autouse=True)
def _logging() -> None:
    """配置测试进程的结构化日志级别。"""
    configure_logging(
        service="realtime-hub",
        role="test",
        instance="test",
        level="ERROR",
        log_format="json",
    )


@pytest.fixture(scope="session")
def postgres_available(settings: Settings) -> bool:
    """检测测试用 Postgres 是否可用。Args: settings。"""
    if os.getenv("REALTIME_TEST_SKIP_DB") == "true":
        return False
    return _reachable(settings.postgres_host, settings.postgres_port)


@pytest.fixture
def codec(settings: Settings) -> JwtCodec:
    """提供与服务配置一致的 JWT 编解码器。Args: settings。"""
    return JwtCodec(
        signing_key=settings.jwt_secret.get_secret_value(),
        verification_keys=settings.verification_keys(),
        issuer=settings.jwt_issuer,
    )


@pytest.fixture
def user_codes() -> FakeUserCodes:
    """提供用户权限码回查替身。"""
    return FakeUserCodes()


@pytest.fixture
def token(codec: JwtCodec, user_codes: FakeUserCodes) -> TokenFactory:
    """提供签发合法访问令牌并登记权限码的工厂函数。Args: codec, user_codes。"""

    def issue(
        *,
        subject: str = "3fa85f64-5717-4562-b3fc-2c963f66afa6",
        codes: tuple[str, ...] = ("opcua:view",),
        ttl_s: int = TOKEN_TTL_S,
    ) -> str:
        """签发访问令牌并记录主体权限码。Args: subject, codes, ttl_s。"""
        raw, _claims = codec.issue(
            subject=subject, token_type="access", ttl_s=ttl_s
        )
        user_codes.grant(subject, frozenset(codes))
        return raw

    return issue


@pytest.fixture
async def application(
    settings: Settings, postgres_available: bool, user_codes: FakeUserCodes
) -> AsyncIterator[FastAPI]:
    """提供注入假权限依赖的测试应用。

    Args: settings, postgres_available, user_codes。
    """
    if not postgres_available:
        pytest.skip("本机连不到 Postgres")
    built_app = build_app(settings)
    built: Container = built_app.state.container
    built_app.state.container = _with_fake_catalog(built, user_codes)
    yield built_app
    await built.fanout.stop()
    await built.pubsub.close()
    await built.database.dispose()
    await built.cache.close()


@pytest.fixture
async def crowded_application(
    settings: Settings, postgres_available: bool, user_codes: FakeUserCodes
) -> AsyncIterator[FastAPI]:
    """提供单票据匿名连接上限为 1 的测试应用。

    Args: settings, postgres_available, user_codes。
    """
    if not postgres_available:
        pytest.skip("本机连不到 Postgres")
    crowded = settings.model_copy(
        update={"public_max_connections_per_ticket": 1}
    )
    built_app = build_app(crowded)
    built: Container = built_app.state.container
    built_app.state.container = _with_fake_catalog(built, user_codes)
    yield built_app
    await built.fanout.stop()
    await built.pubsub.close()
    await built.database.dispose()
    await built.cache.close()


@pytest.fixture
async def app(
    settings: Settings, postgres_available: bool, user_codes: FakeUserCodes
) -> AsyncIterator[httpx.ASGITransport]:
    """提供用于 HTTP 测试的 ASGI 传输层。

    Args: settings, postgres_available, user_codes。
    """
    if not postgres_available:
        pytest.skip("本机连不到 Postgres")
    application = build_app(settings)
    built: Container = application.state.container
    application.state.container = _with_fake_catalog(built, user_codes)
    yield httpx.ASGITransport(app=application)
    await built.fanout.stop()
    await built.pubsub.close()
    await built.database.dispose()
    await built.cache.close()


def _with_fake_catalog(
    built: Container, user_codes: FakeUserCodes
) -> Container:
    """替换容器中的跨服务权限依赖为测试替身。Args: built, user_codes。"""
    registry = TopicRegistry(
        database=built.database,
        catalog=FakeCatalog(),  # type: ignore[arg-type]  # 结构相同的假件
        topics=TopicCrud(),
    )
    codec = JwtCodec(
        signing_key=built.settings.jwt_secret.get_secret_value(),
        verification_keys=built.settings.verification_keys(),
        issuer=built.settings.jwt_issuer,
    )
    return dataclasses.replace(
        built,
        registry=registry,
        session=SessionService(
            SessionDeps(
                codec=codec,
                codes=user_codes,  # type: ignore[arg-type]  # 结构相同的假件
                registry=registry,
                connections=built.connections,
                journal=built.journal,
                public=PublicAccess(
                    grants=built.grants,
                    quota=AnonymousQuota(
                        max_total=built.settings.public_max_connections,
                        max_per_ticket=(
                            built.settings.public_max_connections_per_ticket
                        ),
                    ),
                    ttl_s=built.settings.public_grant_ttl_s,
                ),
            )
        ),
    )


@pytest.fixture
async def client(
    app: httpx.ASGITransport, settings: Settings
) -> AsyncIterator[httpx.AsyncClient]:
    """提供默认携带内部服务密钥的异步测试客户端。Args: app, settings。"""
    async with httpx.AsyncClient(
        transport=app,
        base_url="http://test",
        headers={"X-Service-Key": settings.edge_service_key.get_secret_value()},
    ) as handle:
        yield handle


@pytest.fixture
async def _clean(
    settings: Settings, postgres_available: bool
) -> AsyncIterator[None]:
    """在用例结束后清空相关测试表数据。Args: settings, postgres_available。"""
    yield
    if not postgres_available:
        return
    database = Database(
        dsn=settings.dsn(),
        profile=PoolProfile(),
        search_path=settings.postgres_schema,
    )
    async with database.session() as session:
        for table in TABLES:
            await session.execute(text(f'TRUNCATE TABLE "{table}" CASCADE'))
    await database.dispose()


@pytest.fixture
def expired_token(codec: JwtCodec) -> str:
    """签发一枚已过期的测试访问令牌。Args: codec。"""
    raw, _claims = codec.issue(
        subject="3fa85f64-5717-4562-b3fc-2c963f66afa6",
        token_type="access",
        ttl_s=1,
        now=utcnow() - timedelta(hours=2),
    )
    return raw

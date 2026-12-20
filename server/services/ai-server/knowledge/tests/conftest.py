"""提供知识服务测试共用的全局 fixture。"""

import uuid
from collections.abc import AsyncIterator, Callable, Iterable

import httpx
import pytest
from pydantic import SecretStr

from knowledge_server.app import build_app
from knowledge_server.catalog import (
    KNOWLEDGE_MANAGE,
    KNOWLEDGE_USE,
    KNOWLEDGE_WRITE,
)
from knowledge_server.settings import Settings
from lib.auth import (
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
)
from lib.logging import configure_logging
from lib.utils.timeutils import utcnow

HEADER_TTL_S = 900  # 测试身份头有效时长
FULL_CODES = (KNOWLEDGE_USE, KNOWLEDGE_WRITE, KNOWLEDGE_MANAGE)  # 全量权限码
PLACEHOLDER = "knowledge-test"  # 占位配置取值

HeaderFactory = Callable[..., dict[str, str]]


@pytest.fixture(scope="session", autouse=True)
def _logging() -> None:
    """初始化测试会话日志配置。"""
    configure_logging(
        service="ai-server",
        role="test",
        instance="test",
        log_format="text",
    )


@pytest.fixture
def settings() -> Settings:
    """提供不依赖外部服务的默认测试配置。"""
    return Settings(
        postgres_host=PLACEHOLDER,
        postgres_user=PLACEHOLDER,
        postgres_password=SecretStr(PLACEHOLDER),
        postgres_db=PLACEHOLDER,
        redis_host=PLACEHOLDER,
        objectstore_endpoint="http://knowledge-test:9000",
        objectstore_bucket=PLACEHOLDER,
        objectstore_access_key=SecretStr(PLACEHOLDER),
        objectstore_secret_key=SecretStr("s" * 16),
        edge_signing_secret=SecretStr("s" * 32),
        edge_service_key=SecretStr("k" * 32),
    )


@pytest.fixture
def sign(settings: Settings) -> HeaderFactory:
    """生成用于造出边缘签名身份头的工厂。

    Args: settings。
    """
    secret = settings.edge_signing_secret.get_secret_value()

    def make(
        codes: Iterable[str] = FULL_CODES,
        *,
        lifetime_s: int = HEADER_TTL_S,
        role: str = "admin",
    ) -> dict[str, str]:
        """按指定权限与角色生成签名身份头。

        Args: codes, lifetime_s, role。
        """
        user_id = str(uuid.uuid4())
        encoded_role = encode_identity(role)
        permissions = encode_permissions(codes)
        expires_at = int(utcnow().timestamp()) + lifetime_s
        context = SignedContext(
            user_id=user_id,
            role=encoded_role,
            permissions_b64=permissions,
            expires_at=expires_at,
        )
        return {
            "X-Auth-User-Id": user_id,
            "X-Auth-Username": encode_identity("测试员"),
            "X-Auth-Role": encoded_role,
            "X-Auth-Permissions": permissions,
            "X-Auth-Exp": str(expires_at),
            "X-Auth-Sig": sign_context(secret, context),
        }

    return make


@pytest.fixture
async def app_client(
    settings: Settings, sign: HeaderFactory
) -> AsyncIterator[httpx.AsyncClient]:
    """提供预置全权身份头的应用测试客户端。

    Args: settings, sign。
    """
    transport = httpx.ASGITransport(app=build_app(settings))
    async with httpx.AsyncClient(
        transport=transport, base_url="http://knowledge-test", timeout=10
    ) as client:
        client.headers.update(sign())
        yield client

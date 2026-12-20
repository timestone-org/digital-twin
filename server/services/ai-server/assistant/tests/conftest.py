"""提供助手服务测试所需的全局 pytest fixture。"""

import uuid
from collections.abc import AsyncIterator, Callable, Iterable

import httpx
import pytest
from pydantic import SecretStr

from ai_assistant.app import build_app
from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.settings import Settings
from lib.auth import (
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
)
from lib.logging import configure_logging
from lib.utils.timeutils import utcnow

HEADER_TTL_S = 900  # 身份头默认有效期（秒）
FULL_CODES = (ASSISTANT_USE,)  # 测试用全量权限码
PLACEHOLDER = "assistant-test"  # 占位配置值

HeaderFactory = Callable[..., dict[str, str]]


@pytest.fixture(scope="session", autouse=True)
def _logging() -> None:
    """配置测试会话期间的日志输出。"""
    configure_logging(
        service="ai-server", role="test", instance="test", log_format="text"
    )


@pytest.fixture
def settings() -> Settings:
    """提供默认不连接外部依赖的测试配置。"""
    return Settings(
        postgres_host=PLACEHOLDER,
        postgres_user=PLACEHOLDER,
        postgres_password=SecretStr(PLACEHOLDER),
        postgres_db=PLACEHOLDER,
        redis_host=PLACEHOLDER,
        edge_signing_secret=SecretStr("s" * 32),
        edge_service_key=SecretStr("k" * 32),
    )


@pytest.fixture
def sign(settings: Settings) -> HeaderFactory:
    """返回生成边缘签名身份头字典的工厂函数。

    Args: settings。
    """
    secret = settings.edge_signing_secret.get_secret_value()

    def make(
        codes: Iterable[str] = FULL_CODES,
        *,
        lifetime_s: int = HEADER_TTL_S,
        role: str = "admin",
    ) -> dict[str, str]:
        """按指定权限、有效期与角色构造签名身份头。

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
    """提供默认携带全权身份头的异步测试客户端。

    Args: settings, sign。
    """
    transport = httpx.ASGITransport(app=build_app(settings))
    async with httpx.AsyncClient(
        transport=transport, base_url="http://assistant-test", timeout=10
    ) as client:
        client.headers.update(sign())
        yield client

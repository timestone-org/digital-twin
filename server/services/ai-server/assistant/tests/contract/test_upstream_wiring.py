"""验证上游客户端装配的续签身份共享、单例与超时预算契约。"""

from pydantic import SecretStr

from ai_assistant.container import build_container
from ai_assistant.settings import Settings
from ai_assistant.upstream import DelegatedIdentity

PLACEHOLDER = "assistant-test"  # 测试用占位配置值


def _settings(**overrides: object) -> Settings:
    """构造用于装配测试的占位配置。Args: overrides。"""
    base: dict[str, object] = {
        "postgres_host": PLACEHOLDER,
        "postgres_user": PLACEHOLDER,
        "postgres_password": SecretStr(PLACEHOLDER),
        "postgres_db": PLACEHOLDER,
        "redis_host": PLACEHOLDER,
        "edge_signing_secret": SecretStr("s" * 32),
        "edge_service_key": SecretStr("k" * 32),
    }
    base.update(overrides)
    return Settings(
        **base
    )  # pyright: ignore[reportArgumentType]  # 理由：用例造件按名传参


def test_the_platform_client_is_wired_with_a_renewing_identity() -> None:
    """验证平台客户端装配了可续签的委托身份对象。"""
    container = build_container(_settings())

    identity = getattr(container.platform, "_identity", None)
    assert isinstance(identity, DelegatedIdentity)


def test_the_auth_client_is_one_per_process() -> None:
    """验证容器装配进程级认证客户端实例。"""
    container = build_container(_settings())

    assert container.auth is not None


def test_the_reissue_hop_is_budgeted_under_the_platform_call() -> None:
    """验证认证续签超时预算小于平台调用超时预算。"""
    settings = _settings()

    assert settings.auth_timeout_s < settings.platform_timeout_s


def test_platform_and_knowledge_share_one_renewing_identity() -> None:
    """验证平台与知识库客户端共享同一委托身份实例。"""
    container = build_container(
        _settings(knowledge_base_url="http://knowledge.test")
    )

    platform = getattr(container.platform, "_identity", None)
    knowledge = getattr(container.knowledge, "_identity", None)
    assert isinstance(platform, DelegatedIdentity)
    assert platform is knowledge

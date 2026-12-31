"""验证能力面按当前可用档位选择默认模型与推理强度。"""

from pydantic import SecretStr

from ai_assistant.apps.chat.api.capabilities import capability_of
from ai_assistant.apps.chat.schemas.capability import ModelProfileOut
from ai_assistant.llm import DEFAULT_PROFILE
from ai_assistant.llm.adapters import AdapterDeps
from ai_assistant.llm.registry import ModelRegistry
from ai_assistant.settings import Settings
from llmcore import ModelCatalog, ModelSpec, ProviderSpec

SECRET = SecretStr("s" * 32)  # 测试用签名与服务密钥
CODEX_ID = "8f0c1e3a-0000-7000-8000-000000000003"  # 测试用订阅账号档位 id


def _codex_catalog() -> ModelCatalog:
    """构造包含一路订阅账号的模型目录。"""
    return ModelCatalog(
        providers=(
            ProviderSpec(
                id=CODEX_ID,
                name="我的 Codex",
                kind="codex_oauth",
                base_url="",
                api_key=SecretStr(""),
                is_enabled=True,
                models=(ModelSpec(name="some-codex", kind="chat"),),
            ),
        ),
        assignments=(),
        version="v1",
    )


class _Catalog:
    """提供固定快照的模型目录替身。"""

    def snapshot(self) -> ModelCatalog:
        """返回当前模型目录快照。"""
        return _codex_catalog()

    async def refresh(self, *, is_forced: bool = False) -> ModelCatalog:
        """返回刷新后的模型目录快照。

        Args: is_forced。
        """
        del is_forced
        return _codex_catalog()


class _Tokens:
    """提供凭据可用性探测替身。"""

    async def usable(
        self, provider: str
    ) -> object:  # pragma: no cover  # 理由：能力面只问「在不在」，不取令牌
        """断言能力面不会请求具体令牌。

        Args: provider。
        """
        raise AssertionError(f"这一层不该取令牌：{provider}")


def _settings(**overrides: object) -> Settings:
    """构造带测试默认值的应用配置。

    Args: overrides。
    """
    base: dict[str, object] = {
        "postgres_host": "x",
        "postgres_user": "x",
        "postgres_password": SecretStr("x"),
        "postgres_db": "x",
        "redis_host": "x",
        "edge_signing_secret": SECRET,
        "edge_service_key": SECRET,
        "model_enabled": True,
        "model_api_key": SecretStr("k" * 8),
    }
    base.update(overrides)
    return Settings(
        **base
    )  # pyright: ignore[reportArgumentType]  # 理由：用例造件按名传参


def _registry(**overrides: object) -> ModelRegistry:
    """构造测试用模型注册表。

    Args: overrides。
    """
    return ModelRegistry(
        AdapterDeps(
            settings=_settings(**overrides),
            tokens=_Tokens(),
            catalog=_Catalog(),
        )
    )


def _profile(profile_id: str, *, is_ready: bool) -> ModelProfileOut:
    """构造模型档位输出对象。

    Args: profile_id, is_ready。
    """
    return ModelProfileOut(
        id=profile_id, label=profile_id, is_ready=is_ready, has_vision=False
    )


def test_the_subscription_route_is_the_default_once_it_is_logged_in() -> None:
    """验证订阅路由就绪时成为默认模型档位。"""
    body = capability_of(
        _registry(),
        [
            _profile(DEFAULT_PROFILE, is_ready=True),
            _profile(CODEX_ID, is_ready=True),
        ],
        "medium",
    )

    assert body.default_model_id == CODEX_ID


# fmt: off
def test_a_subscription_that_never_logged_in_does_not_become_the_default(
) -> None:
# fmt: on
    """验证未登录订阅路由不会成为默认模型档位。"""
    body = capability_of(
        _registry(),
        [
            _profile(DEFAULT_PROFILE, is_ready=True),
            _profile(CODEX_ID, is_ready=False),
        ],
        "medium",
    )

    assert body.default_model_id == DEFAULT_PROFILE
    assert body.is_model_enabled is True


def test_no_usable_route_reads_as_the_model_being_off() -> None:
    """验证无可用路由时返回模型未启用状态。"""
    body = capability_of(
        _registry(), [_profile(CODEX_ID, is_ready=False)], "medium"
    )

    assert body.is_model_enabled is False


def test_the_default_effort_comes_from_the_deployment_config() -> None:
    """验证默认推理强度取自部署配置。"""
    body = capability_of(
        _registry(codex_reasoning_effort="high"),
        [_profile(CODEX_ID, is_ready=True)],
        "high",
    )

    assert body.default_effort == "high"

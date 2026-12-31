"""验证新会话默认模型档位与推理档位同能力端点上报结果的一致性契约。"""

from dataclasses import dataclass

from pydantic import SecretStr

from ai_assistant.apps.chat.api.capabilities import capability_of
from ai_assistant.apps.chat.services import model_profiles
from ai_assistant.llm import DEFAULT_PROFILE
from ai_assistant.llm.adapters import AdapterDeps
from ai_assistant.llm.registry import ModelRegistry
from ai_assistant.settings import Settings
from llmcore import ModelCatalog, ModelSpec, ProviderSpec

SECRET = SecretStr("s" * 32)  # 测试签名与服务密钥
CODEX_ID = "8f0c1e3a-0000-7000-8000-000000000003"  # 订阅账号档位标识


def _codex_catalog() -> ModelCatalog:
    """构造包含订阅账号供应商的测试模型目录。"""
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
    """返回固定模型目录快照的目录源替身。"""

    def snapshot(self) -> ModelCatalog:
        """返回当前测试模型目录快照。"""
        return _codex_catalog()

    async def refresh(self, *, is_forced: bool = False) -> ModelCatalog:
        """返回当前测试模型目录快照。

        Args: is_forced。
        """
        del is_forced
        return _codex_catalog()


class _Tokens:
    """用于装配测试的凭据提供方替身。"""

    async def usable(
        self, provider: str
    ) -> object:  # pragma: no cover  # 理由：这一层只问「在不在」，不取令牌
        """断言该层不会请求实际令牌。

        Args: provider。
        """
        raise AssertionError(f"这一层不该取令牌：{provider}")


@dataclass(frozen=True)
class _Status:
    """表示供应商登录状态的简化对象。"""

    is_connected: bool


@dataclass(frozen=True)
class _Logins:
    """返回预设连接状态的登录态查询替身。"""

    is_connected: bool

    async def status(self, provider: str) -> _Status:
        """返回预设的供应商登录状态。

        Args: provider。
        """
        assert provider == CODEX_ID
        return _Status(is_connected=self.is_connected)


def _settings(**overrides: object) -> Settings:
    """构造带最小必填项和测试覆盖项的配置对象。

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
    """构造绑定测试配置与替身依赖的模型注册表。

    Args: overrides。
    """
    return ModelRegistry(
        AdapterDeps(
            settings=_settings(**overrides),
            tokens=_Tokens(),
            catalog=_Catalog(),
        )
    )


async def test_a_logged_in_subscription_is_what_gets_stamped_on_a_new_row() -> (
    None
):
    """验证订阅账号已登录时新会话默认使用该档位及推理档。"""
    defaults = await model_profiles.defaults_of(
        _registry(), _Logins(is_connected=True), effort="high"
    )

    assert defaults.profile == CODEX_ID
    assert defaults.effort == "high"


# fmt: off
async def test_a_subscription_that_never_logged_in_stamps_the_metered_route(
) -> None:
# fmt: on
    """验证订阅账号未登录时新会话默认回退到按量档位。"""
    defaults = await model_profiles.defaults_of(
        _registry(), _Logins(is_connected=False), effort="high"
    )

    assert defaults.profile == DEFAULT_PROFILE


async def test_the_metered_route_gets_no_effort_stamped() -> None:
    """验证回退到按量档位时新会话不写入推理档位。"""
    defaults = await model_profiles.defaults_of(
        _registry(), _Logins(is_connected=False), effort="high"
    )

    assert defaults.effort is None


async def test_no_credential_side_at_all_reads_as_never_logged_in() -> None:
    """验证缺少登录态查询依赖时按未登录处理并选用按量档位。"""
    defaults = await model_profiles.defaults_of(
        _registry(), None, effort="high"
    )

    assert defaults.profile == DEFAULT_PROFILE


# fmt: off
async def test_the_stamped_route_is_the_one_the_capability_endpoint_reports(
) -> None:
# fmt: on
    """验证新建会话默认档位与能力端点上报的默认模型一致。"""
    registry = _registry()
    for connected in (True, False):
        logins = _Logins(is_connected=connected)
        listed = await model_profiles.profiles_of(registry, logins)
        reported = capability_of(registry, listed, "high").default_model_id
        stamped = await model_profiles.defaults_of(
            registry, logins, effort="high"
        )

        assert stamped.profile == reported

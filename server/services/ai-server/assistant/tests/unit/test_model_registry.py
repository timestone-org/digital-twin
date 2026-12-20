"""验证模型注册表的档位列举、默认选择、凭据校验、能力声明与解析契约。"""

from dataclasses import dataclass

import pytest
from pydantic import SecretStr

from ai_assistant.llm import (
    DEFAULT_PROFILE,
    AdapterDeps,
    ModelChoice,
    ModelDisabled,
    ModelRejected,
)
from ai_assistant.llm.registry import ModelRegistry
from ai_assistant.settings import Settings
from llmcore import (
    EMPTY_CATALOG,
    CredentialNotConnected,
    ModelCatalog,
    ModelSpec,
    ProviderSpec,
)

SECRET = SecretStr("s" * 32)  # 测试签名与服务密钥
CODEX_ID = "8f0c1e3a-0000-7000-8000-000000000002"  # 订阅账号档位标识


@dataclass(frozen=True)
class _Token:
    """表示测试用访问令牌信息。"""

    access_token: str = "at-1"
    account_id: str | None = "acc-1"


class _Tokens:
    """用于单元测试的订阅令牌来源替身。"""

    def __init__(self, *, is_connected: bool = True) -> None:
        """初始化令牌来源替身及其连接状态。

        Args: is_connected。
        """
        self.is_connected = is_connected
        self.asked = 0

    async def usable(self, provider: str) -> _Token:
        """按连接状态返回测试令牌或抛出未登录异常。

        Args: provider。
        """
        assert provider == CODEX_ID
        self.asked += 1
        if not self.is_connected:
            raise CredentialNotConnected("还没登录")
        return _Token()


class _Catalog:
    """持有固定快照的测试模型目录源替身。"""

    def __init__(self, catalog: ModelCatalog) -> None:
        """初始化目录源替身。

        Args: catalog。
        """
        self.catalog = catalog

    def snapshot(self) -> ModelCatalog:
        """返回预设模型目录快照。"""
        return self.catalog

    async def refresh(self, *, is_forced: bool = False) -> ModelCatalog:
        """返回预设模型目录快照。

        Args: is_forced。
        """
        del is_forced
        return self.catalog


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
    }
    base.update(overrides)
    return Settings(
        **base
    )  # pyright: ignore[reportArgumentType]  # 理由：用例造件按名传参


def _with_openai() -> Settings:
    """构造启用按量模型配置的测试配置对象。"""
    return _settings(model_enabled=True, model_api_key=SecretStr("k" * 8))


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
                models=(
                    ModelSpec(name="some-codex", kind="chat"),
                    ModelSpec(name="another-codex", kind="chat"),
                ),
            ),
        ),
        assignments=(),
        version="v1",
    )


def _registry(
    settings: Settings,
    *,
    tokens: _Tokens | None = None,
    catalog: ModelCatalog = EMPTY_CATALOG,
) -> ModelRegistry:
    """构造绑定测试依赖的模型注册表。

    Args: settings, tokens, catalog。
    """
    return ModelRegistry(
        AdapterDeps(settings=settings, tokens=tokens, catalog=_Catalog(catalog))
    )


def _codex_registry(*, is_connected: bool = True) -> ModelRegistry:
    """构造仅配置订阅账号档位的模型注册表。

    Args: is_connected。
    """
    return _registry(
        _settings(),
        tokens=_Tokens(is_connected=is_connected),
        catalog=_codex_catalog(),
    )


def test_a_deployment_without_a_model_lists_nothing() -> None:
    """验证未配置任何模型时档位列表为空。"""
    assert _registry(_settings()).profiles() == ()


def test_the_pay_per_token_route_shows_up_when_it_is_configured() -> None:
    """验证配置按量模型时档位列表包含默认按量档位。"""
    listed = _registry(_with_openai()).profiles()
    assert [one.id for one in listed] == [DEFAULT_PROFILE]


def test_the_subscription_route_lists_its_models_and_efforts() -> None:
    """验证订阅账号档位如实暴露其模型列表与推理档位。"""
    codex = _codex_registry().profiles()[0]
    assert codex.models == ("some-codex", "another-codex")
    assert "xhigh" in codex.efforts


def _with_both(*, is_connected: bool = True) -> ModelRegistry:
    """构造同时配置按量与订阅档位的模型注册表。

    Args: is_connected。
    """
    return _registry(
        _with_openai(),
        tokens=_Tokens(is_connected=is_connected),
        catalog=_codex_catalog(),
    )


def test_a_deployment_without_any_route_still_names_a_default() -> None:
    """验证未配置任何档位时默认标识仍返回非空默认档位。"""
    assert _registry(_settings()).default_id() == DEFAULT_PROFILE


def test_only_the_pay_per_token_route_means_it_is_the_default() -> None:
    """验证仅按量档位可用时默认选中按量档位。"""
    registry = _registry(_with_openai())
    assert registry.default_id(ready_ids=[DEFAULT_PROFILE]) == DEFAULT_PROFILE


def test_only_the_subscription_route_means_it_is_the_default() -> None:
    """验证仅订阅档位可用时默认选中订阅档位。"""
    assert _codex_registry().default_id(ready_ids=[CODEX_ID]) == CODEX_ID


def test_with_both_and_the_subscription_logged_in_it_wins() -> None:
    """验证两类档位均可用时默认优先选用已登录订阅档位。"""
    ready = [DEFAULT_PROFILE, CODEX_ID]
    assert _with_both().default_id(ready_ids=ready) == CODEX_ID


# fmt: off
def test_a_configured_but_never_logged_in_subscription_is_not_the_default(
) -> None:
# fmt: on
    """验证已配置但未登录的订阅档位不会被选为默认档位。"""
    registry = _with_both(is_connected=False)
    assert registry.default_id(ready_ids=[DEFAULT_PROFILE]) == DEFAULT_PROFILE


def test_when_no_route_is_usable_the_default_still_names_one() -> None:
    """验证所有档位均不可用时仍返回一个已配置档位标识。"""
    assert _codex_registry().default_id(ready_ids=[]) == CODEX_ID


async def test_an_unknown_profile_falls_back_instead_of_blowing_up() -> None:
    """验证解析未知档位名时会回退到可用默认档位。"""
    model = await _registry(_with_openai()).resolve(
        ModelChoice(profile="没这一路")
    )
    assert model is not None


async def test_the_subscription_route_leases_the_token_first() -> None:
    """验证解析订阅账号模型时会先请求可用令牌。"""
    tokens = _Tokens()
    registry = _registry(_settings(), tokens=tokens, catalog=_codex_catalog())
    await registry.resolve(ModelChoice(profile=CODEX_ID))
    assert tokens.asked == 1


# fmt: off
async def test_a_never_logged_in_subscription_fails_here_not_at_the_endpoint(
) -> None:
# fmt: on
    """验证未登录的订阅档位在解析阶段即抛出未连接异常。"""
    with pytest.raises(CredentialNotConnected):
        await _codex_registry(is_connected=False).resolve(
            ModelChoice(profile=CODEX_ID)
        )


# fmt: off
async def test_the_subscription_route_refuses_an_image_instead_of_sending_it(
) -> None:
# fmt: on
    """验证不支持视觉的订阅档位会拒绝看图请求并给出明确提示。"""
    with pytest.raises(ModelRejected) as caught:
        await _codex_registry().resolve(
            ModelChoice(profile=CODEX_ID, kind="vision")
        )
    assert "不接图" in str(caught.value)


async def test_the_subscription_route_still_takes_a_chat_turn() -> None:
    """验证拒绝视觉请求后订阅档位仍可正常解析对话模型。"""
    chosen = await _codex_registry().resolve(ModelChoice(profile=CODEX_ID))
    assert chosen is not None


# fmt: off
async def test_a_deployment_without_any_route_says_so_instead_of_crashing(
) -> None:
# fmt: on
    """验证未配置任何模型时解析会抛出模型未启用异常。"""
    with pytest.raises(ModelDisabled):
        await _registry(_settings()).resolve(ModelChoice())


def test_the_registry_reports_which_kinds_a_route_takes() -> None:
    """验证注册表准确报告各档位支持的任务类型。"""
    registry = _with_both()
    assert registry.supports(DEFAULT_PROFILE, "vision") is True
    assert registry.supports(CODEX_ID, "vision") is False


def test_the_registry_answers_which_profile_needs_the_wire_rename() -> None:
    """验证注册表准确判断哪些档位需要工具线名改写。"""
    registry = _with_both()
    assert registry.is_codex(CODEX_ID) is True
    assert registry.is_codex(DEFAULT_PROFILE) is False


# fmt: off
def test_an_unknown_profile_takes_the_wire_rename_of_the_route_it_falls_back_to(
) -> None:
# fmt: on
    """验证未知档位沿用其回退目标档位的线名改写判定。"""
    assert _codex_registry().is_codex("上一版配置留下的名字") is True
    assert _registry(_with_openai()).is_codex("同上") is False

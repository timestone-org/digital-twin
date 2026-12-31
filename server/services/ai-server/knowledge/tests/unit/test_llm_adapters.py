"""验证知识库模型适配器装配、能力判定与工具名转换契约（ADR-0041）。"""

import re
from dataclasses import replace
from typing import Any

import pytest
from pydantic import SecretStr

from knowledge_server.apps.chat.services.tools.knowledge import (
    KNOWLEDGE_SPECS,
)
from knowledge_server.llm_adapters import (
    KIND_BUILDERS,
    AdapterDeps,
    CatalogChatAdapter,
)
from knowledge_server.settings import Settings
from llmcore import (
    EMPTY_CATALOG,
    Assignment,
    CodexOAuthAdapter,
    ModelCatalog,
    ModelChoice,
    ModelSpec,
    OpenAiCompatAdapter,
    ProviderSpec,
)
from llmcore.codex import wire_names
from llmcore.reasoning import ReasoningChatOpenAI

SECRET = SecretStr("s" * 32)  # 测试签名密钥
CODEX_ID = "8f0c1e3a-0000-7000-8000-000000000004"  # 订阅供应商标识
ENDPOINT_ID = "8f0c1e3a-0000-7000-8000-000000000005"  # 端点供应商标识
ENDPOINT_PATTERN = re.compile(r"^[a-zA-Z0-9_-]+$")  # 工具名格式正则


class _Token:
    """测试用令牌对象。"""

    access_token = "at-1"
    account_id: str | None = "acc-1"


class _Tokens:
    """记录令牌申请轨迹的测试替身。"""

    def __init__(self) -> None:
        """初始化令牌申请记录。"""
        self.asked: list[str] = []

    async def usable(self, provider: str) -> _Token:
        """返回测试令牌并记录供应商标识。Args: provider。"""
        self.asked.append(provider)
        return _Token()


class _Catalog:
    """提供固定快照的模型目录替身。"""

    def __init__(self, catalog: ModelCatalog) -> None:
        """绑定测试用模型目录。Args: catalog。"""
        self.catalog = catalog

    def snapshot(self) -> ModelCatalog:
        """返回当前模型目录快照。"""
        return self.catalog

    async def refresh(self, *, is_forced: bool = False) -> ModelCatalog:
        """返回当前模型目录。Args: is_forced。"""
        del is_forced
        return self.catalog


def _settings(**overrides: object) -> Settings:
    """构造测试用服务配置。Args: overrides。"""
    base: dict[str, object] = {
        "postgres_host": "x",
        "postgres_user": "x",
        "postgres_password": SecretStr("x"),
        "postgres_db": "x",
        "redis_host": "x",
        "edge_signing_secret": SECRET,
        "edge_service_key": SECRET,
        "objectstore_endpoint": "http://knowledge-test:9000",
        "objectstore_bucket": "knowledge-test",
        "objectstore_access_key": SecretStr("knowledge-test"),
        "objectstore_secret_key": SecretStr("s" * 16),
    }
    base.update(overrides)
    return Settings(
        **base
    )  # pyright: ignore[reportArgumentType]  # 理由：用例造件按名传参


def _with_env() -> Settings:
    """构造启用环境变量模型的测试配置。"""
    return _settings(
        model_enabled=True,
        model_base_url="https://env/v1",
        model_api_key=SecretStr("sk-env"),
        model_chat="env-chat",
    )


def _codex_provider(*, options: dict[str, Any] | None = None) -> ProviderSpec:
    """构造订阅形态供应商配置。Args: options。"""
    return ProviderSpec(
        id=CODEX_ID,
        name="我的 Codex",
        kind="codex_oauth",
        base_url="",
        api_key=SecretStr(""),
        is_enabled=True,
        models=(
            ModelSpec(name="gpt-5-codex", kind="chat"),
            ModelSpec(name="another-codex", kind="chat"),
        ),
        options=options,
    )


def _endpoint_provider() -> ProviderSpec:
    """构造兼容端点供应商配置。"""
    return ProviderSpec(
        id=ENDPOINT_ID,
        name="百炼",
        kind="openai_compat",
        base_url="https://catalog/v1",
        api_key=SecretStr("sk-catalog"),
        is_enabled=True,
        models=(ModelSpec(name="qwen-plus", kind="chat"),),
    )


def _adapter(
    catalog: ModelCatalog,
    *,
    settings: Settings | None = None,
    tokens: _Tokens | None = None,
) -> CatalogChatAdapter:
    """构造测试用目录对话适配器。Args: catalog, settings, tokens。"""
    return CatalogChatAdapter(
        deps=AdapterDeps(
            settings=settings or _settings(),
            catalog=_Catalog(catalog),
            tokens=tokens if tokens is not None else _Tokens(),
        )
    )


def _assigned(provider: ProviderSpec, model: str) -> ModelCatalog:
    """构造将对话用途绑定到指定模型的目录。Args: provider, model。"""
    return ModelCatalog(
        providers=(provider,),
        assignments=(Assignment("knowledge.chat", provider.id, model),),
        version="v1",
    )


def test_this_side_takes_both_shipped_kinds() -> None:
    """验证知识库支持全部已发布的供应商接入形态。"""
    assert set(KIND_BUILDERS) == {"openai_compat", "codex_oauth"}


def test_a_codex_assignment_builds_the_codex_adapter() -> None:
    """验证订阅分配会装配订阅适配器。"""
    made = _adapter(_assigned(_codex_provider(), "gpt-5-codex")).current()
    assert isinstance(made, CodexOAuthAdapter)


def test_an_endpoint_assignment_builds_the_endpoint_adapter() -> None:
    """验证端点分配会装配兼容端点适配器。"""
    made = _adapter(_assigned(_endpoint_provider(), "qwen-plus")).current()
    assert isinstance(made, OpenAiCompatAdapter)


def test_the_assigned_model_is_the_one_that_goes_out() -> None:
    """验证装配结果使用分配指定的模型。"""
    made = _adapter(_assigned(_codex_provider(), "another-codex")).current()
    assert isinstance(made, CodexOAuthAdapter)
    assert made.models == ("another-codex",)


def test_the_effort_configured_on_that_row_is_the_one_used() -> None:
    """验证装配结果保留供应商配置的默认推理强度。"""
    catalog = _assigned(
        _codex_provider(options={"default_effort": "high"}), "gpt-5-codex"
    )
    made = _adapter(catalog).current()
    assert isinstance(made, CodexOAuthAdapter)
    assert made.default_effort == "high"


async def test_building_leases_a_token_for_that_row() -> None:
    """验证构建订阅适配器时按供应商标识申请令牌。"""
    tokens = _Tokens()
    adapter = _adapter(
        _assigned(_codex_provider(), "gpt-5-codex"), tokens=tokens
    )
    await adapter.build(ModelChoice())
    assert tokens.asked == [CODEX_ID]


def test_a_codex_lane_takes_chat_and_summary_but_not_vision() -> None:
    """验证订阅通道仅声明支持对话与摘要能力。"""
    adapter = _adapter(_assigned(_codex_provider(), "gpt-5-codex"))
    assert adapter.supports("chat") is True
    assert adapter.supports("summary") is True
    assert adapter.supports("vision") is False


def test_a_codex_lane_without_a_token_source_is_absent() -> None:
    """验证缺少令牌来源时订阅通道不可用。"""
    adapter = CatalogChatAdapter(
        deps=AdapterDeps(
            settings=_settings(),
            catalog=_Catalog(_assigned(_codex_provider(), "gpt-5-codex")),
        )
    )
    assert adapter.current() is None
    assert adapter.supports("chat") is False


def test_an_unassigned_purpose_falls_back_to_the_environment_lane() -> None:
    """验证未分配用途时回退至环境变量通道。"""
    adapter = _adapter(EMPTY_CATALOG, settings=_with_env())
    made = adapter.current()
    assert isinstance(made, OpenAiCompatAdapter)
    assert made.supports("chat") is True


def test_a_deployment_with_neither_says_it_cannot_answer() -> None:
    """验证目录与环境变量均未配置时不支持对话。"""
    assert _adapter(EMPTY_CATALOG).supports("chat") is False


def test_a_kind_this_side_cannot_build_is_absent_not_silently_metered() -> None:
    """验证不支持的供应商形态不会回退到环境变量通道。"""
    strange = ProviderSpec(
        id="p9",
        name="将来某一家",
        kind="something_new",
        base_url="",
        api_key=SecretStr(""),
        is_enabled=True,
        models=(ModelSpec(name="m", kind="chat"),),
    )
    adapter = _adapter(_assigned(strange, "m"), settings=_with_env())
    assert adapter.current() is None
    assert adapter.supports("chat") is False


@pytest.mark.parametrize(
    ("catalog", "is_codex"),
    [
        (_assigned(_codex_provider(), "gpt-5-codex"), True),
        (_assigned(_endpoint_provider(), "qwen-plus"), False),
        (EMPTY_CATALOG, False),
    ],
    ids=["codex", "endpoint", "absent"],
)
def test_only_the_codex_lane_asks_for_the_wire_rename(
    catalog: ModelCatalog, is_codex: bool
) -> None:
    """验证仅订阅通道要求转换工具名。Args: catalog, is_codex。"""
    assert _adapter(catalog, settings=_with_env()).is_codex_now() is is_codex


def test_every_tool_this_service_declares_survives_the_wire_rename() -> None:
    """验证本服务全部工具名可满足端点约束并无损还原。"""
    for spec in KNOWLEDGE_SPECS:
        wired = wire_names.to_wire(spec.name)
        assert ENDPOINT_PATTERN.fullmatch(wired)
        assert wire_names.from_wire(wired) == spec.name


async def test_model_and_turn_efforts_reach_the_endpoint() -> None:
    """验证模型级与轮次级推理强度均会传入端点配置。"""
    provider = replace(
        _endpoint_provider(),
        models=(
            ModelSpec(
                name="other", kind="chat", knowledge_reasoning_effort="high"
            ),
            ModelSpec(
                name="qwen-plus", kind="chat", knowledge_reasoning_effort="low"
            ),
        ),
        extra_body={"reasoning_effort": "medium", "temperature": 0.4},
    )
    adapter = _adapter(_assigned(provider, "qwen-plus"))
    for effort, expected in ((None, "low"), ("high", "high"), ("none", "none")):
        made = await adapter.build(ModelChoice(effort=effort))
        assert isinstance(made, ReasoningChatOpenAI)
        assert made.extra_body == {
            "reasoning_effort": expected,
            "temperature": 0.4,
        }
    assert provider.extra_body == {
        "reasoning_effort": "medium",
        "temperature": 0.4,
    }

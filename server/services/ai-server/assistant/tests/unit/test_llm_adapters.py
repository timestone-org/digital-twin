"""验证模型适配器装配、视觉端点回落链与按档位隔离断路器的契约。"""

from pydantic import SecretStr

from ai_assistant.container import build_container
from ai_assistant.llm import (
    MODEL_KINDS,
    ModelAdapter,
    ModelChoice,
    ModelKind,
)
from ai_assistant.llm.adapters import (
    KIND_BUILDERS,
    AdapterDeps,
    build_adapters,
)
from ai_assistant.llm.adapters.endpoint import build_env_endpoint
from ai_assistant.settings import Settings
from llmcore.catalog import ModelCatalog, ModelSpec, ProviderSpec
from llmcore.reasoning import ReasoningChatOpenAI

PLACEHOLDER = "assistant-test"  # 测试配置占位字符串


def _settings(
    *,
    model_enabled: bool = False,
    model_api_key: SecretStr | None = None,
    model_chat: str = "chat-model",
    model_vision: str = "vision-model",
    **overrides: object,
) -> Settings:
    """构造带默认占位值的测试配置。

    Args: model_enabled, model_api_key, model_chat, model_vision, overrides。
    """
    base: dict[str, object] = {
        "postgres_host": PLACEHOLDER,
        "postgres_user": PLACEHOLDER,
        "postgres_password": SecretStr(PLACEHOLDER),
        "postgres_db": PLACEHOLDER,
        "redis_host": PLACEHOLDER,
        "edge_signing_secret": SecretStr("s" * 32),
        "edge_service_key": SecretStr("k" * 32),
        "model_enabled": model_enabled,
        "model_api_key": model_api_key,
        "model_chat": model_chat,
        "model_vision": model_vision,
    }
    base.update(overrides)
    return Settings(
        **base
    )  # pyright: ignore[reportArgumentType]  # 理由：用例造件按名传参


def _enabled(**overrides: object) -> Settings:
    """构造已启用模型的测试配置。Args: overrides。"""
    return _settings(
        model_enabled=True, model_api_key=SecretStr("sk-x"), **overrides
    )


async def _built(adapter: ModelAdapter, kind: ModelKind) -> ReasoningChatOpenAI:
    """通过适配器构建指定用途的模型实例并断言类型。Args: adapter, kind。"""
    made = await adapter.build(ModelChoice(kind=kind))
    assert isinstance(made, ReasoningChatOpenAI)
    return made


def test_a_disabled_model_yields_no_adapter() -> None:
    """验证模型未启用时不创建环境变量适配器。"""
    assert build_env_endpoint(_settings()) is None


def test_an_enabled_model_yields_an_adapter() -> None:
    """验证模型启用时可创建环境变量适配器。"""
    assert build_env_endpoint(_enabled()) is not None


async def test_each_kind_resolves_to_its_own_configured_name() -> None:
    """验证对话与视觉档分别解析到各自配置的模型名称。"""
    adapter = build_env_endpoint(
        _enabled(model_chat="talker", model_vision="looker")
    )
    assert adapter is not None
    assert (await _built(adapter, "chat")).model_name == "talker"
    assert (await _built(adapter, "vision")).model_name == "looker"


async def test_the_client_does_not_retry_on_its_own() -> None:
    """验证生成的模型客户端禁用内置重试。"""
    adapter = build_env_endpoint(_enabled())
    assert adapter is not None
    assert (await _built(adapter, "chat")).max_retries == 0


async def test_vision_falls_back_to_the_chat_endpoint_when_unset() -> None:
    """验证未配置视觉端点时视觉档回落至对话端点。"""
    adapter = build_env_endpoint(_enabled(model_base_url="https://one/v1"))
    assert adapter is not None
    built = await _built(adapter, "vision")
    assert str(built.openai_api_base) == "https://one/v1"


async def test_vision_uses_its_own_endpoint_when_configured() -> None:
    """验证配置独立视觉端点时视觉档与对话档各自生效。"""
    adapter = build_env_endpoint(
        _enabled(
            model_base_url="https://one/v1",
            vision_base_url="https://two/v1",
            vision_api_key=SecretStr("sk-two"),
            vision_model="其他家的看图模型",
            vision_timeout_s=300.0,
        )
    )
    assert adapter is not None
    built = await _built(adapter, "vision")
    assert str(built.openai_api_base) == "https://two/v1"
    assert built.model_name == "其他家的看图模型"
    assert built.request_timeout == 300.0
    chat = await _built(adapter, "chat")
    assert str(chat.openai_api_base) == "https://one/v1"


def test_the_vision_key_falls_back_to_the_chat_key_not_to_empty() -> None:
    """验证未配置视觉密钥时回落至对话密钥而非空串。"""
    resolved = _settings(
        model_enabled=True, model_api_key=SecretStr("sk-chat")
    ).endpoint_of("vision")
    assert resolved is not None
    assert resolved.api_key.get_secret_value() == "sk-chat"


def test_an_unconfigured_deployment_has_no_endpoint_at_all() -> None:
    """验证未配置模型时解析端点返回空值。"""
    assert _settings().endpoint_of("chat") is None


def test_the_kind_table_is_explicit() -> None:
    """验证适配器类型注册表显式包含预期供应商形态。"""
    assert set(KIND_BUILDERS) == {"openai_compat", "codex_oauth"}


def test_only_the_reachable_routes_are_built() -> None:
    """验证构建适配器列表时仅包含当前可达的路线。"""
    built = build_adapters(AdapterDeps(settings=_enabled()))
    assert [one.id for one in built] == ["default"]


def test_every_built_adapter_satisfies_the_port() -> None:
    """验证构建出的所有适配器均满足端口协议。"""
    for one in build_adapters(AdapterDeps(settings=_enabled())):
        assert isinstance(one, ModelAdapter)


def test_the_container_keeps_the_model_face_but_reports_nothing_ready() -> None:
    """验证未配置模型时容器仍提供模型接口且上报空就绪列表。"""
    container = build_container(_settings())
    assert container.model is not None
    assert container.models.profiles() == ()
    assert container.models.adapters() == ()


def test_the_container_wires_a_guarded_model_when_it_is_on() -> None:
    """验证启用模型时容器装配带断路器保护的模型接口。"""
    container = build_container(_enabled())
    assert container.model is not None
    assert container.model.breaker.state == "closed"


def test_breakers_are_minted_per_profile_and_kind() -> None:
    """验证断路器按档位与用途维度独立分配并复用实例。"""
    container = build_container(_enabled())
    assert container.model is not None
    book = container.model.breakers
    names = {book[("p-1", kind)].name for kind in MODEL_KINDS}
    assert len(names) == len(MODEL_KINDS)
    assert set(book) == {("p-1", kind) for kind in MODEL_KINDS}
    assert book[("p-1", "chat")] is book[("p-1", "chat")]


async def test_build_adapters_wires_catalog_endpoint_and_codex_providers() -> (
    None
):
    """验证存在目录时按形态注册表装配端点与订阅账号适配器。"""
    catalog = ModelCatalog(
        version="v1",
        providers=(
            ProviderSpec(
                id="p-ep",
                name="端点",
                kind="openai_compat",
                base_url="https://ep.test/v1",
                api_key=SecretStr("sk-ep"),
                is_enabled=True,
                models=(ModelSpec(name="m-chat", kind="chat"),),
            ),
            ProviderSpec(
                id="p-codex",
                name="订阅",
                kind="codex_oauth",
                base_url="",
                api_key=SecretStr(""),
                is_enabled=True,
                models=(ModelSpec(name="gpt-5", kind="chat"),),
            ),
        ),
        assignments=(),
    )

    class _StaticCatalog:
        """返回固定模型目录快照的测试目录源。"""

        def snapshot(self) -> ModelCatalog:
            """返回预置的模型目录快照。"""
            return catalog

        async def refresh(self, *, is_forced: bool = False) -> ModelCatalog:
            """返回预置目录快照。Args: is_forced。"""
            del is_forced
            return catalog

    class _FakeTokens:
        """占位令牌来源，满足订阅适配器装配协议。"""

        async def usable(self, _provider: str) -> object:
            """拒绝意外的令牌获取调用。Args: _provider。"""
            raise AssertionError("not called")

    built = build_adapters(
        AdapterDeps(
            settings=_settings(),
            catalog=_StaticCatalog(),
            tokens=_FakeTokens(),  # pyright: ignore[reportArgumentType]
        )
    )
    assert [one.id for one in built] == ["p-ep", "p-codex"]
    model = await built[0].build(ModelChoice(kind="chat", profile="p-ep"))
    assert isinstance(model, ReasoningChatOpenAI)
    assert model.model_name == "m-chat"

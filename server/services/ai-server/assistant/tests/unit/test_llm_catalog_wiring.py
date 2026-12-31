"""验证模型目录接入助手后的档位映射、用途路由、能力校验与动态刷新契约。"""

from dataclasses import dataclass, replace
from typing import Any

import pytest
from langchain_core.messages import SystemMessage
from pydantic import SecretStr

from ai_assistant.apps.chat.services import model_profiles
from ai_assistant.apps.chat.services.perception.vision import user_message
from ai_assistant.llm import (
    DEFAULT_PROFILE,
    AdapterDeps,
    ModelChoice,
    ModelRejected,
)
from ai_assistant.llm.adapters import (
    build_openai_embedding,
    resolve_embedding_endpoint,
)
from ai_assistant.llm.registry import ModelRegistry
from ai_assistant.settings import Settings
from llmcore import (
    EMPTY_CATALOG,
    Assignment,
    ModelCatalog,
    ModelSpec,
    ProviderSpec,
)

SECRET = SecretStr("s" * 32)  # 测试签名与服务密钥
# 支持视觉的对话模型
CHAT = ModelSpec(name="catalog-chat", kind="chat", has_vision=True)
BLIND = ModelSpec(name="blind-chat", kind="chat")  # 不支持视觉的对话模型
# 嵌入模型规格
EMBED = ModelSpec(name="catalog-embed", kind="embedding", dimensions=8)
CODEX_MODEL = ModelSpec(name="gpt-5-codex", kind="chat")  # Codex 形态模型规格


@dataclass(frozen=True)
class _Token:
    """模拟 OAuth 可用令牌数据。"""

    access_token: str = "test"
    account_id: str | None = None


class _Catalog:
    """持有快照并统计刷新次数的模拟目录源。"""

    def __init__(self, catalog: ModelCatalog = EMPTY_CATALOG) -> None:
        """初始化模拟目录源。Args: catalog。"""
        self.catalog = catalog
        self.refreshed = 0

    def snapshot(self) -> ModelCatalog:
        """返回当前目录快照。"""
        return self.catalog

    async def refresh(self, *, is_forced: bool = False) -> ModelCatalog:
        """记录刷新调用并返回当前目录快照。Args: is_forced。"""
        del is_forced
        self.refreshed += 1
        return self.catalog


class _Tokens:
    """用于断言未触发令牌获取的模拟凭据接口。"""

    async def usable(self, provider: str) -> Any:
        """禁止意外获取令牌并抛出断言错误。Args: provider。"""
        del provider
        raise AssertionError("这几条用例不该真去取令牌")


def _settings(**overrides: object) -> Settings:
    """构造带默认占位的助手测试配置。Args: overrides。"""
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


def _env(**overrides: object) -> Settings:
    """构造已通过环境变量配置对话模型的测试配置。Args: overrides。"""
    return _settings(
        model_enabled=True,
        model_api_key=SecretStr("sk-env"),
        model_chat="env-chat",
        **overrides,
    )


def _endpoint_provider(
    *,
    id: str = "p1",
    name: str = "百炼",
    models: tuple[ModelSpec, ...] = (CHAT, EMBED),
) -> ProviderSpec:
    """构造 OpenAI 兼容端点供应商规格。Args: id, name, models。"""
    return ProviderSpec(
        id=id,
        name=name,
        kind="openai_compat",
        base_url="https://catalog/v1",
        api_key=SecretStr("sk-catalog"),
        is_enabled=True,
        models=models,
        extra_body={"enable_thinking": False},
    )


def _codex_provider(
    *, options: dict[str, Any] | None = None, is_enabled: bool = True
) -> ProviderSpec:
    """构造 Codex OAuth 供应商规格。Args: options, is_enabled。"""
    return ProviderSpec(
        id="p2",
        name="我的 Codex",
        kind="codex_oauth",
        base_url="",
        api_key=SecretStr(""),
        is_enabled=is_enabled,
        models=(CODEX_MODEL,),
        options=options,
    )


def _catalog(
    *providers: ProviderSpec, assignments: tuple[Assignment, ...] = ()
) -> ModelCatalog:
    """组装测试用模型目录快照。Args: providers, assignments。"""
    return ModelCatalog(
        providers=providers, assignments=assignments, version="v1"
    )


def _registry(catalog: ModelCatalog, settings: Settings) -> ModelRegistry:
    """构造注入模拟目录源与凭据接口的模型注册表。Args: catalog, settings。"""
    return ModelRegistry(
        AdapterDeps(
            settings=settings, tokens=_Tokens(), catalog=_Catalog(catalog)
        )
    )


def test_each_configured_provider_becomes_a_profile() -> None:
    """验证每个已配置供应商均会映射为可选档位。"""
    registry = _registry(
        _catalog(_endpoint_provider(), _codex_provider()), _settings()
    )
    listed = registry.profiles()
    assert [one.id for one in listed] == ["p1", "p2"]
    assert [one.label for one in listed] == ["百炼", "我的 Codex"]


async def test_an_assigned_purpose_picks_that_model_on_that_route() -> None:
    """验证已分配用途时解析出指定供应商上的对应模型。"""
    catalog = _catalog(
        _endpoint_provider(models=(BLIND, CHAT)),
        assignments=(Assignment("assistant.chat", "p1", "catalog-chat"),),
    )
    built = await _registry(catalog, _settings()).resolve(
        ModelChoice(profile="p1")
    )
    assert (
        built.model_name == "catalog-chat"
    )  # pyright: ignore[reportAttributeAccessIssue]


async def test_an_unassigned_kind_falls_back_within_the_same_route() -> None:
    """验证未显式分配的用途在当前供应商内部回落选型。"""
    catalog = _catalog(_endpoint_provider(models=(BLIND, CHAT)))
    built = await _registry(catalog, _env()).resolve(
        ModelChoice(profile="p1", kind="summary")
    )
    assert (
        built.model_name == "blind-chat"
    )  # pyright: ignore[reportAttributeAccessIssue]


async def test_a_route_without_a_vision_model_refuses_the_vision_kind() -> None:
    """验证缺少视觉模型的供应商在请求视觉用途时拒绝调用。"""
    catalog = _catalog(_endpoint_provider(models=(BLIND,)))
    registry = _registry(catalog, _settings())
    assert registry.supports("p1", "vision") is False
    with pytest.raises(ModelRejected, match="不接图"):
        await registry.resolve(ModelChoice(profile="p1", kind="vision"))


def test_the_environment_route_steps_aside_for_its_own_kind() -> None:
    """验证环境变量档位仅对同形态目录供应商让位。"""
    with_endpoint = _registry(_catalog(_endpoint_provider()), _env())
    assert [one.id for one in with_endpoint.profiles()] == ["p1"]
    with_codex = _registry(_catalog(_codex_provider()), _env())
    assert [one.id for one in with_codex.profiles()] == ["p2", DEFAULT_PROFILE]


def test_an_empty_catalog_leaves_the_environment_route_alone() -> None:
    """验证目录为空时保留环境变量配置的默认档位。"""
    registry = _registry(EMPTY_CATALOG, _env())
    assert [one.id for one in registry.profiles()] == [DEFAULT_PROFILE]


def test_a_disabled_provider_is_not_a_profile() -> None:
    """验证已禁用的供应商不会出现在可选档位中。"""
    registry = _registry(
        _catalog(_codex_provider(is_enabled=False)), _settings()
    )
    assert registry.profiles() == ()


def test_an_unknown_kind_is_absent_rather_than_guessed() -> None:
    """验证未知形态的供应商不会生成档位。"""
    strange = ProviderSpec(
        id="p9",
        name="将来某一家",
        kind="something_new",
        base_url="",
        api_key=SecretStr(""),
        is_enabled=True,
        models=(CHAT,),
    )
    assert _registry(_catalog(strange), _settings()).profiles() == ()


def test_a_codex_route_reports_its_own_models_and_efforts() -> None:
    """验证 Codex 档位正确上报其模型列表、视觉能力与推理强度选项。"""
    registry = _registry(
        _catalog(_codex_provider(options={"default_effort": "high"})),
        _settings(),
    )
    profile = registry.profiles()[0]
    assert profile.models == ("gpt-5-codex",)
    assert profile.has_vision is False
    assert profile.efforts == ("low", "medium", "high", "xhigh")


def test_codex_vision_capability_follows_the_registered_model() -> None:
    """验证 Codex 档位视觉能力随已注册模型属性变化。"""
    provider = replace(
        _codex_provider(), models=(replace(CODEX_MODEL, has_vision=True),)
    )
    registry = _registry(_catalog(provider), _settings())
    assert registry.profiles()[0].has_vision is True
    assert registry.supports("p2", "vision") is True


async def test_codex_vision_selects_the_assigned_capable_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 Codex 视觉请求选用已分配支持视觉的模型。Args: monkeypatch。"""
    provider = replace(
        _codex_provider(),
        models=(BLIND, CHAT, replace(CODEX_MODEL, has_vision=True)),
    )
    catalog = _catalog(
        provider,
        assignments=(Assignment("assistant.vision", "p2", CODEX_MODEL.name),),
    )

    async def usable(self: _Tokens, provider: str) -> _Token:
        """断言供应商标识并返回模拟令牌。Args: provider。"""
        del self
        assert provider == "p2"
        return _Token()

    monkeypatch.setattr(_Tokens, "usable", usable)
    built = await _registry(catalog, _settings()).resolve(
        ModelChoice(profile="p2", kind="vision")
    )
    assert built.model_name == CODEX_MODEL.name
    uri = "data:image/png;base64,aW1hZ2U="
    payload = built._get_request_payload(
        [SystemMessage(content="识别图片"), user_message("图里是什么", [uri])]
    )
    assert payload["instructions"] == "识别图片"
    assert payload["input"][0]["content"][1] == {
        "type": "input_image",
        "image_url": uri,
    }


def test_codex_vision_refreshes_when_the_catalog_changes() -> None:
    """验证目录变更后 Codex 档位视觉能力实时更新。"""
    provider = _codex_provider()
    source = _Catalog(_catalog(provider))
    registry = ModelRegistry(
        AdapterDeps(settings=_settings(), tokens=_Tokens(), catalog=source)
    )
    assert not registry.supports("p2", "vision")
    source.catalog = ModelCatalog(
        providers=(replace(provider, models=(CHAT,)),),
        assignments=(),
        version="v2",
    )
    assert registry.supports("p2", "vision")
    assert registry.profiles()[0].has_vision
    source.catalog = ModelCatalog(
        providers=(provider,),
        assignments=(),
        version="v3",
    )
    assert not registry.profiles()[0].has_vision


def test_a_codex_route_needs_the_credential_face() -> None:
    """验证未提供凭据接口时 Codex 供应商不生成档位。"""
    registry = ModelRegistry(
        AdapterDeps(
            settings=_settings(), catalog=_Catalog(_catalog(_codex_provider()))
        )
    )
    assert registry.profiles() == ()


def test_the_login_routes_are_named_for_the_credential_face() -> None:
    """验证登录引用列表仅返回需要登录凭据的供应商标识。"""
    registry = _registry(
        _catalog(_endpoint_provider(), _codex_provider()), _settings()
    )
    assert registry.login_refs() == ("p2",)


def test_the_default_follows_the_chat_assignment() -> None:
    """验证默认档位跟随对话用途的目录分配配置。"""
    catalog = _catalog(
        _endpoint_provider(),
        _endpoint_provider(id="p3", name="另一家"),
        assignments=(Assignment("assistant.chat", "p3", "catalog-chat"),),
    )
    assert _registry(catalog, _settings()).default_id() == "p3"


def test_the_default_stays_on_something_usable() -> None:
    """验证默认分配不可用时回退至就绪档位。"""
    catalog = _catalog(
        _endpoint_provider(),
        _codex_provider(),
        assignments=(Assignment("assistant.chat", "p2", "gpt-5-codex"),),
    )
    registry = _registry(catalog, _settings())
    assert registry.default_id(ready_ids=["p1"]) == "p1"


def test_the_adapters_are_rebuilt_when_the_catalog_changes() -> None:
    """验证适配器集合在目录版本未变时复用、变更时重建。"""
    source = _Catalog(_catalog(_endpoint_provider()))
    registry = ModelRegistry(
        AdapterDeps(settings=_settings(), tokens=_Tokens(), catalog=source)
    )
    first = registry.adapters()
    assert registry.adapters() is first
    source.catalog = ModelCatalog(
        providers=(_endpoint_provider(id="p5", name="换了一家"),),
        assignments=(),
        version="v2",
    )
    assert [one.id for one in registry.adapters()] == ["p5"]


async def test_resolving_refreshes_the_catalog_first() -> None:
    """验证解析模型前会先刷新目录。"""
    source = _Catalog(_catalog(_endpoint_provider()))
    registry = ModelRegistry(AdapterDeps(settings=_settings(), catalog=source))
    built = await registry.resolve(ModelChoice(profile="p1"))
    assert source.refreshed == 1
    assert (
        built.model_name == "catalog-chat"
    )  # pyright: ignore[reportAttributeAccessIssue]


async def test_listing_profiles_refreshes_the_catalog_first() -> None:
    """验证查询可用档位列表前会先刷新目录。"""
    source = _Catalog(_catalog(_endpoint_provider()))
    registry = ModelRegistry(AdapterDeps(settings=_settings(), catalog=source))
    listed = await model_profiles.profiles_of(registry, None)
    assert source.refreshed == 1
    assert listed[0].models == ["catalog-chat"]


def test_the_embedding_route_follows_the_catalog_too() -> None:
    """验证嵌入模型解析与装配遵循目录分配配置。"""
    deps = AdapterDeps(
        settings=_settings(),
        catalog=_Catalog(
            _catalog(
                _endpoint_provider(),
                assignments=(
                    Assignment("assistant.embedding", "p1", "catalog-embed"),
                ),
            )
        ),
    )
    endpoint = resolve_embedding_endpoint(deps)
    assert endpoint is not None
    assert endpoint.model == "catalog-embed"
    assert endpoint.dimensions == 8
    embedder = build_openai_embedding(deps)
    assert embedder is not None
    assert embedder.is_ready is True
    assert embedder.model == "catalog-embed"


def test_the_embedding_route_is_absent_without_catalog_or_environment() -> None:
    """验证无目录与环境配置时不装配嵌入模型且空目录处于未就绪状态。"""
    assert build_openai_embedding(AdapterDeps(settings=_settings())) is None
    made = build_openai_embedding(
        AdapterDeps(settings=_settings(), catalog=_Catalog())
    )
    assert made is not None
    assert made.is_ready is False


async def test_a_rotated_key_takes_effect_without_any_other_change() -> None:
    """验证目录版本不变时轮换的密钥仍会即时生效。"""
    source = _Catalog(_catalog(_endpoint_provider()))
    registry = ModelRegistry(AdapterDeps(settings=_settings(), catalog=source))
    await registry.resolve(ModelChoice(profile="p1"))
    rotated = ProviderSpec(
        id="p1",
        name="百炼",
        kind="openai_compat",
        base_url="https://catalog/v1",
        api_key=SecretStr("sk-rotated"),
        is_enabled=True,
        models=(CHAT,),
    )
    source.catalog = ModelCatalog(
        providers=(rotated,), assignments=(), version="v1"
    )
    built = await registry.resolve(ModelChoice(profile="p1"))
    assert (
        built.openai_api_key is not None
    )  # pyright: ignore[reportAttributeAccessIssue]
    assert (
        built.openai_api_key.get_secret_value()  # pyright: ignore[reportAttributeAccessIssue]
        == "sk-rotated"
    )

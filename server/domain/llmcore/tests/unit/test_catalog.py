"""验证模型目录的用途解析、序列化校验、摘要计算与端点契约。"""

import pytest
from pydantic import SecretStr

from llmcore import (
    EMPTY_CATALOG,
    PROVIDER_KIND_OPENAI_COMPAT,
    Assignment,
    CatalogMalformed,
    ModelCatalog,
    ModelSpec,
    ProviderSpec,
    catalog_version,
)

CHAT = ModelSpec(name="chat-1", kind="chat", has_vision=True)  # 测试对话模型
# 测试嵌入模型
EMBED = ModelSpec(name="embed-1", kind="embedding", dimensions=1024)
RERANK = ModelSpec(name="rerank-1", kind="rerank")  # 测试重排模型


def _provider(
    *,
    is_enabled: bool = True,
    models: tuple[ModelSpec, ...] = (CHAT, EMBED),
    kind: str = PROVIDER_KIND_OPENAI_COMPAT,
) -> ProviderSpec:
    """构造测试用的提供方配置。

    Args: is_enabled, models, kind。
    """
    return ProviderSpec(
        id="p1",
        name="百炼",
        kind=kind,
        base_url="https://endpoint/v1",
        api_key=SecretStr("sk-secret"),
        is_enabled=is_enabled,
        models=models,
        extra_body={"enable_thinking": True},
    )


def _catalog(provider: ProviderSpec, *assignments: Assignment) -> ModelCatalog:
    """构造包含单个提供方与分配列表的模型目录。

    Args: provider, assignments。
    """
    return ModelCatalog(providers=(provider,), assignments=assignments)


def test_an_assigned_chat_purpose_resolves_to_its_endpoint() -> None:
    """验证已分配的对话用途可解析出完整端点信息。"""
    catalog = _catalog(_provider(), Assignment("a.chat", "p1", "chat-1"))
    endpoint = catalog.chat_endpoint("a.chat", timeout_s=30.0)
    assert endpoint is not None
    assert endpoint.base_url == "https://endpoint/v1"
    assert endpoint.model == "chat-1"
    assert endpoint.timeout_s == 30.0
    assert endpoint.extra_body == {"enable_thinking": True}
    assert endpoint.api_key.get_secret_value() == "sk-secret"


def test_an_assigned_embedding_purpose_carries_its_dimensions() -> None:
    """验证已分配的嵌入用途保留模型维度配置。"""
    catalog = _catalog(_provider(), Assignment("a.embed", "p1", "embed-1"))
    endpoint = catalog.embedding_endpoint("a.embed", timeout_s=10.0)
    assert endpoint is not None
    assert endpoint.model == "embed-1"
    assert endpoint.dimensions == 1024


def test_an_unassigned_purpose_resolves_to_nothing() -> None:
    """验证未分配的用途解析结果为空。"""
    catalog = _catalog(_provider())
    assert catalog.resolve("a.chat") is None
    assert catalog.chat_endpoint("a.chat", timeout_s=1.0) is None


def test_a_disabled_provider_is_as_good_as_unassigned() -> None:
    """验证停用提供方的用途分配解析为空。"""
    catalog = _catalog(
        _provider(is_enabled=False), Assignment("a.chat", "p1", "chat-1")
    )
    assert catalog.resolve("a.chat") is None


def test_a_chat_model_never_serves_an_embedding_purpose() -> None:
    """验证对话模型不会解析为嵌入端点。"""
    catalog = _catalog(_provider(), Assignment("a.embed", "p1", "chat-1"))
    assert catalog.embedding_endpoint("a.embed", timeout_s=1.0) is None
    assert catalog.chat_endpoint("a.embed", timeout_s=1.0) is not None


def test_an_embedding_model_without_dimensions_is_not_usable() -> None:
    """验证缺少维度的嵌入模型无法解析为可用端点。"""
    bare = ModelSpec(name="embed-x", kind="embedding")
    catalog = _catalog(
        _provider(models=(bare,)), Assignment("a.embed", "p1", "embed-x")
    )
    assert catalog.embedding_endpoint("a.embed", timeout_s=1.0) is None


def test_the_wire_shape_round_trips() -> None:
    """验证线形目录数据可正确反序列化并保留关键字段。"""
    body = {
        "version": "v1",
        "providers": [
            {
                "id": "p1",
                "name": "百炼",
                "base_url": "https://endpoint/v1",
                "api_key": "sk-secret",
                "is_enabled": True,
                "extra_body": None,
                "models": [
                    {"name": "chat-1", "kind": "chat", "has_vision": False},
                    {
                        "name": "embed-1",
                        "kind": "embedding",
                        "dimensions": 1536,
                    },
                ],
            }
        ],
        "assignments": [
            {"purpose": "a.chat", "provider_id": "p1", "model_name": "chat-1"}
        ],
    }
    catalog = ModelCatalog.from_wire(body)
    assert catalog.version == "v1"
    assert catalog.resolve("a.chat") is not None
    assert catalog.providers[0].model_named("embed-1") == ModelSpec(
        name="embed-1", kind="embedding", dimensions=1536
    )


@pytest.mark.parametrize(
    "body",
    [
        None,
        "not a catalog",
        {"providers": [{"id": "", "name": "x"}]},
        {"assignments": [{"purpose": "a"}]},
    ],
    ids=["none", "text", "provider-without-id", "assignment-half"],
)
def test_a_malformed_wire_is_rejected(body: object) -> None:
    """验证非法线形目录输入会抛出格式异常。

    Args: body。
    """
    with pytest.raises(CatalogMalformed):
        ModelCatalog.from_wire(body)


def test_the_empty_catalog_is_empty() -> None:
    """验证空目录常量处于空状态且不解析任何用途。"""
    assert EMPTY_CATALOG.is_empty
    assert EMPTY_CATALOG.resolve("anything") is None


def test_the_version_digest_ignores_the_secret() -> None:
    """验证目录版本摘要不受密钥取值变化影响。"""
    one = _provider()
    other = ProviderSpec(
        id=one.id,
        name=one.name,
        kind=one.kind,
        base_url=one.base_url,
        api_key=SecretStr("another-secret"),
        is_enabled=one.is_enabled,
        models=one.models,
        extra_body=one.extra_body,
    )
    assert catalog_version((one,), ()) == catalog_version((other,), ())


def test_the_version_digest_changes_with_the_assignment() -> None:
    """验证目录版本摘要会随用途分配变化而更新。"""
    provider = _provider()
    before = catalog_version((provider,), ())
    after = catalog_version(
        (provider,), (Assignment("a.chat", "p1", "chat-1"),)
    )
    assert before != after


def test_a_non_endpoint_provider_resolves_to_no_endpoint() -> None:
    """验证非端点型提供方不返回对话端点但保留解析结果。"""
    catalog = _catalog(
        _provider(kind="codex_oauth"), Assignment("a.chat", "p1", "chat-1")
    )
    assert catalog.chat_endpoint("a.chat", timeout_s=30.0) is None
    assert catalog.resolve("a.chat") is not None


def test_a_non_endpoint_provider_resolves_to_no_embedding_endpoint() -> None:
    """验证非端点型提供方不返回嵌入端点。"""
    catalog = _catalog(
        _provider(kind="codex_oauth"), Assignment("a.embed", "p1", "embed-1")
    )
    assert catalog.embedding_endpoint("a.embed", timeout_s=10.0) is None


def test_an_endpoint_can_be_built_on_a_named_model() -> None:
    """验证可基于指定提供方与对话模型构造端点。"""
    provider = _provider()
    endpoint = ModelCatalog(providers=(provider,), assignments=()).endpoint_on(
        provider, CHAT, timeout_s=12.0
    )
    assert endpoint is not None
    assert endpoint.model == "chat-1"
    assert endpoint.timeout_s == 12.0


def test_an_embedding_model_never_becomes_a_chat_endpoint() -> None:
    """验证嵌入模型不能直接构造对话端点。"""
    provider = _provider()
    assert (
        ModelCatalog(providers=(provider,), assignments=()).endpoint_on(
            provider, EMBED, timeout_s=12.0
        )
        is None
    )


def test_disabled_providers_stay_out_of_the_enabled_list() -> None:
    """验证停用提供方不出现在启用列表中但仍可按标识查询。"""
    catalog = _catalog(_provider(is_enabled=False))
    assert catalog.enabled_providers() == ()
    assert catalog.provider("p1") is not None
    assert catalog.provider("nope") is None


def test_models_are_listed_per_kind_in_registration_order() -> None:
    """验证按类型查询模型时仅返回对应类别的模型。"""
    assert _provider().models_of("chat") == (CHAT,)
    assert _provider().models_of("embedding") == (EMBED,)


def test_an_assignment_is_readable_even_when_it_points_at_a_disabled_one() -> (
    None
):
    """验证指向停用提供方的原始分配记录仍可读取。"""
    catalog = _catalog(
        _provider(is_enabled=False), Assignment("a.chat", "p1", "chat-1")
    )
    assert catalog.resolve("a.chat") is None
    assigned = catalog.assigned("a.chat")
    assert assigned is not None
    assert assigned.provider_id == "p1"


def test_the_wire_defaults_to_the_openai_compatible_kind() -> None:
    """验证线形数据缺少类型字段时默认为兼容端点型提供方。"""
    catalog = ModelCatalog.from_wire(
        {
            "version": "v1",
            "providers": [
                {
                    "id": "p1",
                    "name": "百炼",
                    "base_url": "https://endpoint/v1",
                    "api_key": "sk-1",
                    "models": [{"name": "chat-1", "kind": "chat"}],
                }
            ],
            "assignments": [],
        }
    )
    assert catalog.providers[0].kind == PROVIDER_KIND_OPENAI_COMPAT
    assert catalog.providers[0].is_endpoint_based


def test_the_wire_carries_the_kind_and_its_options() -> None:
    """验证线形数据可正确还原提供方类型及附加选项。"""
    catalog = ModelCatalog.from_wire(
        {
            "version": "v1",
            "providers": [
                {
                    "id": "p2",
                    "name": "Codex",
                    "kind": "codex_oauth",
                    "options": {"default_effort": "high"},
                    "models": [{"name": "gpt-5-codex", "kind": "chat"}],
                }
            ],
            "assignments": [],
        }
    )
    provider = catalog.providers[0]
    assert provider.kind == "codex_oauth"
    assert provider.options == {"default_effort": "high"}
    assert not provider.is_endpoint_based
    assert provider.base_url == ""


def test_the_version_digest_changes_with_the_kind() -> None:
    """验证目录版本摘要会随提供方类型变化而更新。"""
    plain = _provider()
    other = _provider(kind="codex_oauth")
    assert catalog_version((plain,), ()) != catalog_version((other,), ())


def _rerank_provider(
    options: dict[str, object] | None = None,
) -> ProviderSpec:
    """构造测试用的重排提供方配置。

    Args: options。
    """
    return ProviderSpec(
        id="p1",
        name="重排那一路",
        kind=PROVIDER_KIND_OPENAI_COMPAT,
        base_url="https://endpoint/v1",
        api_key=SecretStr("sk-secret"),
        is_enabled=True,
        models=(RERANK,),
        options=options,
    )


def test_an_assigned_rerank_purpose_carries_the_configured_dialect() -> None:
    """验证已分配的重排用途会携带配置的方言标识。"""
    catalog = _catalog(
        _rerank_provider({"rerank_dialect": "dashscope"}),
        Assignment("a.rerank", "p1", "rerank-1"),
    )
    endpoint = catalog.rerank_endpoint("a.rerank", timeout_s=8.0)
    assert endpoint is not None
    assert endpoint.model == "rerank-1"
    assert endpoint.dialect == "dashscope"
    assert endpoint.timeout_s == 8.0


def test_an_unconfigured_dialect_is_an_empty_string_not_a_guess() -> None:
    """验证未配置重排方言时返回空字符串。"""
    catalog = _catalog(
        _rerank_provider(), Assignment("a.rerank", "p1", "rerank-1")
    )
    endpoint = catalog.rerank_endpoint("a.rerank", timeout_s=8.0)
    assert endpoint is not None
    assert endpoint.dialect == ""


def test_a_dialect_that_is_not_a_string_is_read_as_unconfigured() -> None:
    """验证非字符串类型的重排方言配置按未配置处理。"""
    provider = _rerank_provider({"rerank_dialect": 7})
    assert provider.rerank_dialect == ""


def test_a_rerank_purpose_never_resolves_to_a_chat_model() -> None:
    """验证重排用途不会解析为对话模型端点。"""
    catalog = _catalog(_provider(), Assignment("a.rerank", "p1", "chat-1"))
    assert catalog.rerank_endpoint("a.rerank", timeout_s=1.0) is None


def test_a_login_based_lane_has_no_rerank_endpoint() -> None:
    """验证登录型提供方不返回重排端点。"""
    provider = ProviderSpec(
        id="p1",
        name="订阅那一路",
        kind="codex_oauth",
        base_url="",
        api_key=SecretStr(""),
        is_enabled=True,
        models=(RERANK,),
    )
    catalog = _catalog(provider, Assignment("a.rerank", "p1", "rerank-1"))
    assert catalog.rerank_endpoint("a.rerank", timeout_s=1.0) is None


def test_rerank_models_are_listed_under_their_own_kind() -> None:
    """验证重排模型仅在重排类别下列出。"""
    provider = _provider(models=(CHAT, EMBED, RERANK))
    assert provider.models_of("rerank") == (RERANK,)

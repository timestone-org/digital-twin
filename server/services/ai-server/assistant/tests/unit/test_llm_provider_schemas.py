"""验证模型供应商创建、更新与探测入参模式及拒绝路径契约。"""

import pytest
from pydantic import SecretStr, ValidationError

from ai_server.apps.llm_providers.enums import (
    PROVIDER_KIND_CODEX_OAUTH,
    PROVIDER_KIND_OPENAI_COMPAT,
)
from ai_server.apps.llm_providers.schemas import (
    LlmModelIn,
    LlmProbeIn,
    LlmProviderIn,
    LlmProviderUpdateIn,
)


def _provider(**overrides: object) -> LlmProviderIn:
    """构造基础供应商入参并应用字段覆盖。

    Args: overrides。
    """
    base: dict[str, object] = {
        "name": "百炼",
        "base_url": "https://endpoint/compatible-mode/v1",
        "api_key": SecretStr("sk-x"),
        "models": [{"name": "qwen-plus", "kind": "chat"}],
    }
    base.update(overrides)
    return LlmProviderIn.model_validate(base)


def test_a_minimal_provider_validates() -> None:
    """验证最小合法供应商入参通过校验并填入默认值。"""
    made = _provider()
    assert made.is_enabled is True
    assert made.models[0].has_vision is False
    assert made.extra_body is None


def test_an_embedding_model_needs_dimensions() -> None:
    """验证嵌入模型缺少维数时被拒绝。"""
    with pytest.raises(ValidationError, match="维数"):
        LlmModelIn.model_validate({"name": "e", "kind": "embedding"})


def test_a_chat_model_must_not_carry_dimensions() -> None:
    """验证对话模型携带维数时被拒绝。"""
    with pytest.raises(ValidationError, match="嵌入模型"):
        LlmModelIn.model_validate(
            {"name": "c", "kind": "chat", "dimensions": 1536}
        )


def test_an_unknown_kind_is_rejected() -> None:
    """验证未知模型类别被拒绝。"""
    with pytest.raises(ValidationError, match="种类"):
        LlmModelIn.model_validate({"name": "x", "kind": "audio"})


def test_duplicate_model_names_on_one_provider_are_rejected() -> None:
    """验证同一供应商下重复的模型名被拒绝。"""
    with pytest.raises(ValidationError, match="重复"):
        _provider(
            models=[
                {"name": "same", "kind": "chat"},
                {"name": "same", "kind": "chat"},
            ]
        )


@pytest.mark.parametrize(
    "base_url",
    ["ftp://x/v1", "endpoint/v1", "", "https://", "ws://host/v1"],
    ids=["ftp", "no-scheme", "empty", "scheme-only", "websocket"],
)
def test_a_non_http_endpoint_is_rejected(base_url: str) -> None:
    """验证非 HTTP(S) 端点地址被拒绝。

    Args: base_url。
    """
    with pytest.raises(ValidationError):
        _provider(base_url=base_url)


def test_an_empty_api_key_is_rejected() -> None:
    """验证空 API 密钥被拒绝。"""
    with pytest.raises(ValidationError):
        _provider(api_key=SecretStr(""))


@pytest.mark.parametrize(
    "url", ["ws://asr:10095/", "wss://[::1]:10095/speech/"]
)
def test_funasr_accepts_a_full_websocket_address_without_a_key(
    url: str,
) -> None:
    """验证 FunASR 接受无密钥的合法 WebSocket 地址。

    Args: url。
    """
    provider = _provider(
        kind="funasr",
        base_url=url,
        api_key=None,
        models=[{"name": "2pass", "kind": "asr"}],
    )
    assert provider.base_url == url
    assert provider.api_key is None
    assert LlmProbeIn(kind="funasr", base_url=url).api_key is None


@pytest.mark.parametrize(
    "url",
    [
        "https://asr/",
        "ws://user:secret@asr",
        "ws://asr?q=x",
        "ws://asr#frag",
        "ws://asr:99999",
        "ws://asr:0",
        "ws://asr/has space",
        "ws://[::1",
    ],
)
def test_funasr_rejects_malformed_or_credential_bearing_urls(url: str) -> None:
    """验证 FunASR 拒绝非法或携带凭据的地址。

    Args: url。
    """
    with pytest.raises(ValidationError, match="FunASR 地址"):
        LlmProbeIn(kind="funasr", base_url=url)


def test_funasr_rejects_missing_or_wrong_models() -> None:
    """验证 FunASR 拒绝缺失或非 2pass 模型声明。"""
    with pytest.raises(ValidationError, match="须登记一个 2pass"):
        _provider(kind="funasr", base_url="ws://asr", models=[])
    with pytest.raises(ValidationError, match="使用 2pass"):
        _provider(
            kind="funasr",
            base_url="ws://asr",
            models=[{"name": "other", "kind": "asr"}],
        )


def test_unknown_fields_are_rejected_rather_than_ignored() -> None:
    """验证未知字段被拒绝而非静默忽略。"""
    with pytest.raises(ValidationError):
        _provider(api_key_hint="…abcd")


def test_the_update_body_distinguishes_absent_from_null_extra_body() -> None:
    """验证更新入参区分 extra_body 缺省与显式 null。"""
    untouched = LlmProviderUpdateIn.model_validate({"name": "改名"})
    cleared = LlmProviderUpdateIn.model_validate({"extra_body": None})
    assert "extra_body" not in untouched.model_fields_set
    assert "extra_body" in cleared.model_fields_set
    assert cleared.extra_body is None


def test_the_default_kind_is_the_endpoint_one() -> None:
    """验证未指定形态时默认为兼容端点形态。"""
    assert _provider().kind == PROVIDER_KIND_OPENAI_COMPAT


def test_an_endpoint_provider_without_a_base_url_is_rejected() -> None:
    """验证兼容端点供应商缺少端点地址时被拒绝。"""
    with pytest.raises(ValidationError, match="端点地址"):
        _provider(base_url=None)


def test_an_endpoint_provider_without_a_key_is_rejected() -> None:
    """验证兼容端点供应商缺少 API 密钥时被拒绝。"""
    with pytest.raises(ValidationError, match="API 密钥"):
        _provider(api_key=None)


def test_a_login_based_provider_validates_without_an_endpoint() -> None:
    """验证登录形态供应商无需端点地址与密钥即可通过校验。"""
    made = LlmProviderIn.model_validate(
        {
            "name": "Codex",
            "kind": PROVIDER_KIND_CODEX_OAUTH,
            "models": [{"name": "gpt-5-codex", "kind": "chat"}],
            "options": {"default_effort": "high"},
        }
    )
    assert made.base_url is None
    assert made.api_key is None


def test_a_login_based_provider_must_not_carry_an_endpoint() -> None:
    """验证登录形态供应商携带端点地址时被拒绝。"""
    with pytest.raises(ValidationError, match="靠登录"):
        LlmProviderIn.model_validate(
            {
                "name": "Codex",
                "kind": PROVIDER_KIND_CODEX_OAUTH,
                "base_url": "https://endpoint/v1",
                "models": [],
            }
        )


def test_a_login_based_provider_rejects_embedding_models() -> None:
    """验证登录形态供应商拒绝登记嵌入模型。"""
    with pytest.raises(ValidationError, match="登记不了"):
        LlmProviderIn.model_validate(
            {
                "name": "Codex",
                "kind": PROVIDER_KIND_CODEX_OAUTH,
                "models": [{"name": "e", "kind": "embedding", "dimensions": 8}],
            }
        )


def test_an_unknown_effort_is_rejected() -> None:
    """验证未知推理档位取值被拒绝。"""
    with pytest.raises(ValidationError, match="推理档位"):
        LlmProviderIn.model_validate(
            {
                "name": "Codex",
                "kind": PROVIDER_KIND_CODEX_OAUTH,
                "models": [],
                "options": {"default_effort": "turbo"},
            }
        )


def test_an_unknown_option_key_is_rejected() -> None:
    """验证未知选项键被拒绝。"""
    with pytest.raises(ValidationError, match="不认识配置项"):
        LlmProviderIn.model_validate(
            {
                "name": "Codex",
                "kind": PROVIDER_KIND_CODEX_OAUTH,
                "models": [],
                "options": {"temperature": 1},
            }
        )


def test_an_endpoint_provider_has_no_reasoning_effort_to_configure() -> None:
    """验证兼容端点供应商拒绝推理档位选项。"""
    with pytest.raises(ValidationError, match="不认识配置项"):
        _provider(options={"default_effort": "high"})


def test_the_endpoint_kind_takes_a_rerank_dialect() -> None:
    """验证兼容端点供应商接受合法的重排方言选项。"""
    made = _provider(
        models=[{"name": "gte-rerank", "kind": "rerank"}],
        options={"rerank_dialect": "dashscope"},
    )
    assert made.options == {"rerank_dialect": "dashscope"}


def test_an_unknown_rerank_dialect_is_rejected() -> None:
    """验证未支持的重排方言取值被拒绝。"""
    with pytest.raises(ValidationError, match="重排线形"):
        _provider(options={"rerank_dialect": "cohere-v3"})


def test_a_login_based_provider_rejects_rerank_models() -> None:
    """验证登录形态供应商拒绝登记重排模型。"""
    with pytest.raises(ValidationError, match="登记不了"):
        LlmProviderIn.model_validate(
            {
                "name": "Codex",
                "kind": PROVIDER_KIND_CODEX_OAUTH,
                "models": [{"name": "r", "kind": "rerank"}],
            }
        )


def test_a_login_based_provider_has_no_rerank_dialect_to_configure() -> None:
    """验证登录形态供应商拒绝重排方言选项。"""
    with pytest.raises(ValidationError, match="不认识配置项"):
        LlmProviderIn.model_validate(
            {
                "name": "Codex",
                "kind": PROVIDER_KIND_CODEX_OAUTH,
                "models": [],
                "options": {"rerank_dialect": "jina"},
            }
        )


def test_a_rerank_model_carries_no_dimensions() -> None:
    """验证重排模型携带维数时被拒绝。"""
    with pytest.raises(ValidationError, match="只有嵌入模型"):
        _provider(
            models=[
                {"name": "gte-rerank", "kind": "rerank", "dimensions": 1024}
            ]
        )


def test_an_unknown_provider_kind_is_rejected() -> None:
    """验证未登记的供应商形态被拒绝。"""
    with pytest.raises(ValidationError, match="未登记的供应商形态"):
        _provider(kind="ollama")


def test_the_update_body_carries_no_kind() -> None:
    """验证更新入参不包含供应商形态字段。"""
    assert "kind" not in LlmProviderUpdateIn.model_fields


@pytest.mark.parametrize(
    "options",
    [
        {"lang": ""},
        {"lang": 2},
        {"lang": "a" * 33},
        {"formula_enabled": "false"},
        {"table_enabled": 0},
        {"secret": "value"},
    ],
)
def test_mineru_rejects_invalid_parse_options(
    options: dict[str, object],
) -> None:
    """验证 MinerU 拒绝非法的解析选项。

    Args: options。
    """
    with pytest.raises(ValidationError):
        _provider(
            kind="mineru",
            models=[{"kind": "parser", "name": "pipeline"}],
            options=options,
        )


def test_mineru_only_registers_the_pipeline_parser() -> None:
    """验证 MinerU 仅允许登记 pipeline 解析模型。"""
    with pytest.raises(ValidationError):
        _provider(kind="mineru", models=[{"kind": "parser", "name": "unused"}])
    with pytest.raises(ValidationError):
        _provider(kind="mineru", models=[{"kind": "chat", "name": "pipeline"}])
    with pytest.raises(ValidationError):
        _provider(
            kind="openai_compat",
            models=[{"kind": "parser", "name": "pipeline"}],
        )

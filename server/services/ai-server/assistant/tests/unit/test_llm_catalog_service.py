"""验证下发模型目录的密钥解密、异常项剔除、版本号摘要与脱敏提示契约。"""

import uuid

from ai_server.apps.llm_providers.enums import (
    PROVIDER_KIND_CODEX_OAUTH,
    PROVIDER_KIND_OPENAI_COMPAT,
)
from ai_server.apps.llm_providers.models import LlmProvider
from ai_server.apps.llm_providers.services.catalog_service import (
    CatalogAssignmentOut,
    _provider_out,
    _version,
)
from ai_server.apps.llm_providers.services.provider_service import (
    key_hint,
    models_of,
)
from lib.crypto import SecretCipher

# 主测试加密器
CIPHER = SecretCipher("llm-provider-secret-0123456789abcdef", label="t")
# 异钥测试加密器
OTHER = SecretCipher("another-secret-value-0123456789abcdef", label="t")


def _row(
    *, api_key: str = "sk-secret", cipher: SecretCipher = CIPHER
) -> LlmProvider:
    """构造带加密密钥和模型列表的测试供应商记录。Args: api_key, cipher。"""
    return LlmProvider(
        id=uuid.UUID("3fa85f64-5717-4562-b3fc-2c963f66afa6"),
        name="百炼",
        kind=PROVIDER_KIND_OPENAI_COMPAT,
        base_url="https://endpoint/v1",
        api_key_enc=cipher.encrypt(api_key),
        api_key_hint=key_hint(api_key),
        is_enabled=True,
        extra_body_json={"enable_thinking": True},
        models_json=[
            {"name": "chat-1", "kind": "chat", "has_vision": True},
            {
                "name": "embed-1",
                "kind": "embedding",
                "has_vision": False,
                "dimensions": 1024,
            },
            "not a model",
        ],
        notes="",
    )


def test_the_catalog_carries_the_decrypted_key_and_the_models() -> None:
    """验证目录项包含解密后的密钥、扩展参数与有效模型列表。"""
    out = _provider_out(_row(), CIPHER)
    assert out is not None
    assert out.api_key == "sk-secret"
    assert out.extra_body == {"enable_thinking": True}
    assert [one.name for one in out.models] == ["chat-1", "embed-1"]
    assert out.models[1].dimensions == 1024


def test_an_undecryptable_key_drops_the_whole_provider() -> None:
    """验证密钥无法解密时整条供应商被从目录中剔除。"""
    assert _provider_out(_row(cipher=OTHER), CIPHER) is None


def test_the_version_ignores_the_secret_but_not_the_assignment() -> None:
    """验证目录版本摘要忽略密钥变化但反映用途分配变化。"""
    one = _provider_out(_row(api_key="k1"), CIPHER)
    other = _provider_out(_row(api_key="k2"), CIPHER)
    assert one is not None
    assert other is not None
    assert _version([one], []) == _version([other], [])
    assigned = CatalogAssignmentOut(
        purpose="assistant.chat", provider_id=one.id, model_name="chat-1"
    )
    assert _version([one], [assigned]) != _version([one], [])


def test_malformed_model_rows_are_skipped_not_fatal() -> None:
    """验证解析模型列表时跳过格式非法条目。"""
    names = [one.name for one in models_of(_row())]
    assert names == ["chat-1", "embed-1"]


def test_the_key_hint_shows_only_a_tail() -> None:
    """验证密钥提示仅保留尾部字符并对过短密钥脱敏。"""
    assert key_hint("sk-1234567890") == "…7890"
    assert key_hint("abc") == "…***"


def test_a_login_based_provider_ships_without_a_key() -> None:
    """验证基于登录态的供应商无需密钥即可正常下发。"""
    row = LlmProvider(
        id=uuid.UUID("3fa85f64-5717-4562-b3fc-2c963f66afa7"),
        name="Codex",
        kind=PROVIDER_KIND_CODEX_OAUTH,
        base_url=None,
        api_key_enc=None,
        api_key_hint="",
        is_enabled=True,
        options_json={"default_effort": "high"},
        models_json=[{"name": "gpt-5-codex", "kind": "chat"}],
        notes="",
    )
    out = _provider_out(row, CIPHER)
    assert out is not None
    assert out.kind == PROVIDER_KIND_CODEX_OAUTH
    assert out.api_key == ""
    assert out.base_url == ""
    assert out.options == {"default_effort": "high"}


def test_the_version_changes_with_the_kind() -> None:
    """验证供应商形态变更会导致目录版本摘要变化。"""
    plain = _provider_out(_row(), CIPHER)
    assert plain is not None
    switched = plain.model_copy(update={"kind": PROVIDER_KIND_CODEX_OAUTH})
    assert _version([plain], []) != _version([switched], [])

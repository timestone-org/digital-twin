"""验证助手配置对象的启动期校验与默认值约束。"""

import pytest
from pydantic import SecretStr, ValidationError

from ai_assistant.settings import DB_SCHEMA, HTTP_PORT, Settings

PLACEHOLDER = "assistant-test"  # 测试用配置占位值


def _settings(
    *,
    model_enabled: bool = False,
    model_api_key: SecretStr | None = None,
    model_extra_body: str = "",
    **overrides: object,
) -> Settings:
    """构造仅含占位值的助手配置对象并应用覆盖项。

    Args: model_enabled, model_api_key, model_extra_body, overrides。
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
        "model_extra_body": model_extra_body,
    }
    base.update(overrides)
    return Settings(
        **base
    )  # pyright: ignore[reportArgumentType]  # 理由：用例造件按名传参


def test_model_is_off_by_default_and_needs_no_key() -> None:
    """验证模型默认关闭且无需配置密钥。"""
    settings = _settings()
    assert settings.model_enabled is False
    assert settings.model_api_key is None


@pytest.mark.parametrize("tokens", [-1, 0, 1023])
def test_context_budget_rejects_too_small_windows(tokens: int) -> None:
    """验证低于下限的上下文预算会被配置校验拒绝。

    Args: tokens。
    """
    with pytest.raises(ValidationError) as caught:
        _settings(model_context_tokens=tokens)
    assert caught.value.errors()[0]["loc"] == ("model_context_tokens",)


@pytest.mark.parametrize("tokens", [1024, 32768])
def test_context_budget_accepts_minimum_and_default(tokens: int) -> None:
    """验证最小合法值与默认规模的上下文预算均可通过校验。

    Args: tokens。
    """
    assert _settings(model_context_tokens=tokens).model_context_tokens == tokens


def test_model_on_without_key_is_rejected_at_startup() -> None:
    """验证启用模型但未提供密钥时启动校验会失败。"""
    with pytest.raises(ValidationError) as error:
        _settings(model_enabled=True)
    assert "ASSISTANT_MODEL_API_KEY" in str(error.value)


def test_model_on_with_a_blank_key_is_rejected_too() -> None:
    """验证启用模型但密钥为空白字符串时启动校验会失败。"""
    for blank in ("", "   "):
        with pytest.raises(ValidationError) as error:
            _settings(model_enabled=True, model_api_key=SecretStr(blank))
        assert "ASSISTANT_MODEL_API_KEY" in str(error.value)


def test_model_on_with_key_is_accepted() -> None:
    """验证启用模型并提供非空密钥时可通过校验。"""
    settings = _settings(model_enabled=True, model_api_key=SecretStr("sk-x"))
    assert settings.model_enabled is True
    assert settings.model_api_key is not None


def test_service_defaults_match_the_slot_reserved_by_the_architecture() -> None:
    """验证默认服务端口与数据库 schema 与服务约定常量一致。"""
    settings = _settings()
    assert settings.app_http_port == HTTP_PORT
    assert settings.postgres_schema == DB_SCHEMA


def test_an_empty_extra_body_is_simply_not_configured() -> None:
    """验证空白扩展请求体配置会被视作未配置。"""
    assert _settings(model_extra_body="").extra_body() is None
    assert _settings(model_extra_body="   ").extra_body() is None


def test_a_json_object_is_handed_to_the_endpoint_as_is() -> None:
    """验证合法 JSON 对象形式的扩展请求体会原样解析返回。"""
    given = _settings(model_extra_body='{"enable_thinking": true}')

    assert given.extra_body() == {"enable_thinking": True}


def test_a_broken_extra_body_refuses_to_start() -> None:
    """验证非 JSON 格式的扩展请求体会在启动期校验失败。"""
    with pytest.raises(ValidationError):
        _settings(model_extra_body="not-json")


def test_extra_body_must_be_an_object_not_a_list() -> None:
    """验证非对象类型的 JSON 扩展请求体会被校验拒绝。"""
    with pytest.raises(ValidationError):
        _settings(model_extra_body="[1, 2]")


def test_a_broken_vision_extra_body_refuses_to_start() -> None:
    """验证非法的视觉模型扩展请求体会在启动期校验失败。"""
    with pytest.raises(ValidationError):
        _settings(vision_extra_body="not-json")


def test_a_separate_vision_endpoint_without_its_own_key_refuses_to_start() -> (
    None
):
    """验证独立视觉端点未配置专属密钥时会在启动期校验失败。"""
    with pytest.raises(ValidationError):
        _settings(
            model_enabled=True,
            model_api_key=SecretStr("sk-chat"),
            model_base_url="https://one/v1",
            vision_base_url="https://two/v1",
        )


def test_the_same_endpoint_for_both_kinds_needs_no_second_key() -> None:
    """验证视觉与对话共用同一端点时可复用对话密钥。"""
    settings = _settings(
        model_enabled=True,
        model_api_key=SecretStr("sk-chat"),
        model_base_url="https://one/v1",
        vision_base_url="https://one/v1",
    )
    resolved = settings.endpoint_of("vision")
    assert resolved is not None
    assert resolved.api_key.get_secret_value() == "sk-chat"


def test_an_mcp_server_needing_auth_without_a_token_refuses_to_start() -> None:
    """验证需鉴权的 MCP 服务缺少令牌时会在启动期校验失败。"""
    with pytest.raises(ValidationError):
        _settings(
            mcp_servers=(
                '[{"name":"a","url":"https://a/mcp","is_auth_required":true}]'
            )
        )


def test_an_mcp_server_with_its_token_starts_fine() -> None:
    """验证需鉴权的 MCP 服务在提供令牌时可通过配置校验。"""
    settings = _settings(
        mcp_servers='[{"name":"a","url":"https://a/mcp","is_auth_required":true}]',
        mcp_tokens=SecretStr('{"a":"tok"}'),
    )
    assert settings.mcp_token_map() == {"a": "tok"}
    assert len(settings.mcp_server_list()) == 1


def test_a_non_http_mcp_url_is_refused() -> None:
    """验证非 HTTP 协议的 MCP 服务地址会被校验拒绝。"""
    with pytest.raises(ValidationError):
        _settings(mcp_servers='[{"name":"a","url":"stdio:///usr/bin/thing"}]')


def test_no_mcp_configured_is_simply_empty() -> None:
    """验证未配置 MCP 服务时返回空列表与空写工具集合。"""
    settings = _settings()
    assert settings.mcp_server_list() == ()
    assert settings.mcp_write_names() == frozenset()

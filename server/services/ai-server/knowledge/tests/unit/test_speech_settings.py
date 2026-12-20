"""验证语音输入相关配置项的启用条件与取值校验契约。"""

import pytest
from pydantic import SecretStr

from knowledge_server.settings import Settings

PLACEHOLDER = "knowledge-test"  # 测试用占位配置值


def _base() -> dict[str, object]:
    """构造不含语音开关的最小合法测试配置字典。"""
    return {
        "_env_file": None,
        "postgres_host": PLACEHOLDER,
        "postgres_user": PLACEHOLDER,
        "postgres_password": SecretStr(PLACEHOLDER),
        "postgres_db": PLACEHOLDER,
        "redis_host": PLACEHOLDER,
        "objectstore_endpoint": "http://knowledge-test:9000",
        "objectstore_bucket": PLACEHOLDER,
        "objectstore_access_key": SecretStr(PLACEHOLDER),
        "objectstore_secret_key": SecretStr("s" * 16),
        "edge_signing_secret": SecretStr("s" * 32),
        "edge_service_key": SecretStr("k" * 32),
    }


def test_speech_is_off_by_default_and_the_url_is_not_checked() -> None:
    """验证语音输入默认关闭且不校验地址字段。"""
    settings = Settings(**_base())  # pyright: ignore[reportArgumentType]
    assert settings.asr_enabled is False
    assert settings.asr_url == ""


def test_enabled_without_a_url_is_rejected() -> None:
    """验证启用语音输入但未提供服务地址时拒绝配置。"""
    with pytest.raises(ValueError, match="KNOWLEDGE_ASR_URL"):
        Settings(  # pyright: ignore[reportArgumentType]
            **_base(), asr_enabled=True
        )


def test_enabled_with_an_http_url_is_rejected() -> None:
    """验证启用语音输入但提供非 WebSocket 地址时拒绝配置。"""
    with pytest.raises(ValueError, match="ws://"):
        Settings(  # pyright: ignore[reportArgumentType]
            **_base(), asr_enabled=True, asr_url="http://192.0.2.16:10095"
        )


@pytest.mark.parametrize(
    "url", ["ws://192.0.2.16:10095", "wss://asr.example.test/"]
)
def test_enabled_with_a_ws_url_is_accepted(url: str) -> None:
    """验证合法 WebSocket 地址通过校验且默认时限符合契约。Args: url。"""
    settings = Settings(  # pyright: ignore[reportArgumentType]
        **_base(), asr_enabled=True, asr_url=url
    )
    assert settings.asr_enabled is True
    assert settings.asr_final_timeout_s == 5.0
    assert settings.asr_idle_timeout_s == 30.0
    assert settings.asr_max_utterance_s == 60.0
    assert settings.asr_tail_silence_s == 3.0


def test_a_zero_tail_silence_is_rejected() -> None:
    """验证尾静音时长为零时拒绝配置。"""
    with pytest.raises(ValueError, match="asr_tail_silence_s"):
        Settings(  # pyright: ignore[reportArgumentType]
            **_base(), asr_tail_silence_s=0
        )

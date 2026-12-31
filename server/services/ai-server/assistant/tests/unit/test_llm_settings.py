"""验证模型目录密钥配置的可选性与最小长度校验契约。"""

import pytest
from pydantic import SecretStr, ValidationError

from ai_server.catalog_settings import LLM_PROVIDER_SECRET_MIN_LENGTH
from ai_server.settings import Settings


def _with_secret(secret: SecretStr | None) -> Settings:
    """构造仅替换目录密钥字段的配置对象。

    Args: secret。
    """
    return Settings(llm_provider_secret=secret)


def test_the_secret_may_be_absent_which_means_the_catalog_is_off() -> None:
    """验证未配置目录密钥时允许为空。"""
    assert _with_secret(None).llm_provider_secret is None


def test_a_secret_of_the_minimum_length_is_kept() -> None:
    """验证恰好达到最小长度的目录密钥会被保留。"""
    given = SecretStr("k" * LLM_PROVIDER_SECRET_MIN_LENGTH)
    assert _with_secret(given).llm_provider_secret == given


def test_a_short_secret_is_rejected_at_startup() -> None:
    """验证短于最小长度的目录密钥在初始化时被拒绝。"""
    short = SecretStr("k" * (LLM_PROVIDER_SECRET_MIN_LENGTH - 1))
    with pytest.raises(ValidationError, match="AI_LLM_PROVIDER_SECRET"):
        _with_secret(short)

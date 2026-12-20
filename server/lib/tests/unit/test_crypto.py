"""验证对称加解密契约：短密钥拒绝、往返加解密及坏密文处理。"""

import logging

import pytest

from lib.crypto import MIN_SECRET_CHARS, SecretCipher

SECRET_A = "a" * MIN_SECRET_CHARS  # 测试用主密钥
SECRET_B = "b" * MIN_SECRET_CHARS  # 测试用轮换密钥


def test_short_secret_is_rejected() -> None:
    """验证长度不足最小要求的密钥会被拒绝。"""
    with pytest.raises(ValueError, match=str(MIN_SECRET_CHARS)):
        SecretCipher("x" * (MIN_SECRET_CHARS - 1), label="unit")


def test_encrypt_and_decrypt_roundtrip_unicode_without_leaking_plaintext() -> (
    None
):
    """验证含 Unicode 的明文加解密往返一致且密文不暴露明文。"""
    cipher = SecretCipher(SECRET_A, label="unit")
    token = cipher.encrypt("sk-中文-secret-value")
    assert "sk-中文-secret-value" not in token
    assert cipher.decrypt(token) == "sk-中文-secret-value"


@pytest.mark.parametrize(
    "bad_token",
    ["not-a-fernet-token", "非ASCII密文"],
    ids=["corrupt-ascii", "non-ascii"],
)
def test_undecryptable_token_returns_none_and_logs_error(
    caplog: pytest.LogCaptureFixture, bad_token: str
) -> None:
    """验证无法解密的密文返回 None 并记录错误日志。Args: caplog, bad_token。"""
    cipher = SecretCipher(SECRET_A, label="provider-key")
    with caplog.at_level(logging.ERROR, logger="lib.crypto"):
        result = cipher.decrypt(bad_token)
    assert result is None
    assert any(
        getattr(record, "payload", {}).get("event") == "secret_undecryptable"
        and getattr(record, "payload", {}).get("label") == "provider-key"
        for record in caplog.records
    )


def test_token_encrypted_with_different_secret_returns_none() -> None:
    """验证使用不同密钥加密的密文解密时返回 None。"""
    first = SecretCipher(SECRET_A, label="rotated")
    second = SecretCipher(SECRET_B, label="rotated")
    token = first.encrypt("top-secret")
    assert second.decrypt(token) is None

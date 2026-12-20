"""口令加解密器的往返校验与不可解密输入处理契约测试。"""

from platform_server.apps.collect.services.credentials import CredentialCipher

SECRET = "unit-test-credential-secret-0123456789"  # 测试用加密密钥


def test_a_password_round_trips() -> None:
    """验证口令加密后再解密能够还原原文。"""
    cipher = CredentialCipher(SECRET)
    token = cipher.encrypt("s3cr3t-p@ss")
    assert token != "s3cr3t-p@ss"
    assert cipher.decrypt(token) == "s3cr3t-p@ss"


def test_the_legacy_placeholder_reads_as_none() -> None:
    """验证历史占位符解密时返回 None。"""
    assert CredentialCipher(SECRET).decrypt("configured") is None


def test_a_foreign_key_cannot_read_the_token() -> None:
    """验证不同密钥无法解密生成的密文并返回 None。"""
    token = CredentialCipher(SECRET).encrypt("s3cr3t-p@ss")
    other = CredentialCipher("another-credential-secret-0123456789ab")
    assert other.decrypt(token) is None


def test_two_ciphers_with_the_same_secret_interoperate() -> None:
    """验证相同密钥构造的两个加解密器可以互通。"""
    token = CredentialCipher(SECRET).encrypt("s3cr3t-p@ss")
    assert CredentialCipher(SECRET).decrypt(token) == "s3cr3t-p@ss"

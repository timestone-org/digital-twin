"""口令加解密器的往返校验与不可解密输入处理契约测试。"""

from lib.crypto import SecretCipher

SECRET = "unit-test-credential-secret-0123456789"  # 测试用加密密钥
LABEL = "collect-credential"  # 测试用凭据标签


def test_a_password_round_trips() -> None:
    """验证口令加密后再解密能够还原原文。"""
    cipher = SecretCipher(SECRET, label=LABEL)
    token = cipher.encrypt("s3cr3t-p@ss")
    assert token != "s3cr3t-p@ss"
    assert cipher.decrypt(token) == "s3cr3t-p@ss"


def test_the_legacy_placeholder_reads_as_none() -> None:
    """验证历史占位符解密时返回 None。"""
    assert SecretCipher(SECRET, label=LABEL).decrypt("configured") is None


def test_a_foreign_key_cannot_read_the_token() -> None:
    """验证不同密钥无法解密生成的密文并返回 None。"""
    token = SecretCipher(SECRET, label=LABEL).encrypt("s3cr3t-p@ss")
    other = SecretCipher("another-credential-secret-0123456789ab", label=LABEL)
    assert other.decrypt(token) is None


def test_two_ciphers_with_the_same_secret_interoperate() -> None:
    """验证相同密钥构造的两个加解密器可以互通。"""
    token = SecretCipher(SECRET, label=LABEL).encrypt("s3cr3t-p@ss")
    assert SecretCipher(SECRET, label=LABEL).decrypt(token) == "s3cr3t-p@ss"

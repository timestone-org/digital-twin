"""验证口令散列的不可逆性、随机加盐及异常散列拒认契约。"""

from lib.auth import PasswordHasher

HASHER = PasswordHasher(  # 单测用口令散列器实例
    time_cost=1, memory_cost_kib=8, parallelism=1
)


def test_hash_never_contains_the_plaintext() -> None:
    """验证散列结果不包含明文口令。"""
    hashed = HASHER.hash("correct horse battery")
    assert "correct horse battery" not in hashed


def test_same_password_hashes_differently_each_time() -> None:
    """验证相同口令每次生成的散列值不同。"""
    assert HASHER.hash("same-input-1") != HASHER.hash("same-input-1")


def test_verify_accepts_the_original_and_rejects_others() -> None:
    """验证口令校验接受原口令并拒绝错误或空口令。"""
    hashed = HASHER.hash("Passw0rd12")
    assert HASHER.verify("Passw0rd12", hashed)
    assert not HASHER.verify("Passw0rd13", hashed)
    assert not HASHER.verify("", hashed)


def test_corrupt_hash_is_rejected_without_raising() -> None:
    """验证损坏的散列值返回不匹配而不抛出异常。"""
    assert not HASHER.verify("anything", "not-a-hash")


def test_needs_rehash_flags_weaker_parameters() -> None:
    """验证强度低于当前配置的散列会被标记为需要重算。"""
    weak = PasswordHasher(time_cost=1, memory_cost_kib=8, parallelism=1)
    strong = PasswordHasher(time_cost=3, memory_cost_kib=64, parallelism=1)
    assert strong.needs_rehash(weak.hash("Passw0rd12"))
    assert not weak.needs_rehash(weak.hash("Passw0rd12"))


def test_needs_rehash_on_corrupt_hash_is_true() -> None:
    """验证损坏的散列值会被标记为需要重算。"""
    assert HASHER.needs_rehash("garbage")

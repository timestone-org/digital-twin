"""验证标识生成契约：UUIDv7 时间序与随机性、uuid5 内容寻址确定性。"""

import uuid

from lib.utils.ids import uuid5_of, uuid7

NAMESPACE = uuid.UUID("6ba7b810-9dad-11d1-80b4-00c04fd430c8")  # 测试命名空间


def test_uuid7_declares_version_and_rfc4122_variant() -> None:
    """验证 UUIDv7 声明正确的版本号与 RFC 4122 变体位。"""
    value = uuid7()
    assert value.version == 7
    assert (value.int >> 62) & 0b11 == 0b10


def test_uuid7_carries_the_millisecond_timestamp_in_its_prefix() -> None:
    """验证 UUIDv7 前缀携带指定毫秒级时间戳。"""
    value = uuid7(now_ms=0x0123456789AB)
    assert value.int >> 80 == 0x0123456789AB


def test_uuid7_sorts_by_time_so_btree_inserts_append() -> None:
    """验证不同毫秒生成的 UUIDv7 按时间先后递增排序。"""
    earlier = uuid7(now_ms=1_700_000_000_000)
    later = uuid7(now_ms=1_700_000_001_000)
    assert earlier < later


def test_uuid7_is_random_within_the_same_millisecond() -> None:
    """验证同一毫秒内生成的 UUIDv7 具有随机唯一性。"""
    stamped = {uuid7(now_ms=1_700_000_000_000) for _ in range(64)}
    assert len(stamped) == 64


def test_uuid5_of_is_deterministic_so_reimport_is_idempotent() -> None:
    """验证相同输入下 uuid5_of 每次返回一致标识。"""
    assert uuid5_of(NAMESPACE, "a", "b") == uuid5_of(NAMESPACE, "a", "b")


def test_uuid5_of_separates_parts_so_ab_c_differs_from_a_bc() -> None:
    """验证 uuid5_of 会区分不同切分方式的参数序列。"""
    assert uuid5_of(NAMESPACE, "ab", "c") != uuid5_of(NAMESPACE, "a", "bc")


def test_uuid5_of_depends_on_the_namespace() -> None:
    """验证不同命名空间下相同输入生成不同 uuid5 标识。"""
    other = uuid.UUID("6ba7b811-9dad-11d1-80b4-00c04fd430c8")
    assert uuid5_of(NAMESPACE, "x") != uuid5_of(other, "x")

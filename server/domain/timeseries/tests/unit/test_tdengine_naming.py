"""验证 TDengine 超级表常量及点位与台账子表确定性命名契约。"""

from __future__ import annotations

import re
from uuid import UUID

import pytest

from timeseries import (
    DATASET_SUBTABLE_PREFIX,
    POINT_SUBTABLE_PREFIX,
    TDENGINE_DATASET_PAYLOAD_MAX_BYTES,
    TDENGINE_DATASET_RECORDS_STABLE,
    TDENGINE_POINT_HISTORY_STABLE,
    TDENGINE_VALUE_TEXT_MAX_BYTES,
    InvalidNodeKey,
    dataset_subtable_name,
    point_subtable_name,
)

_SUBTABLE_PATTERN = re.compile(r"^[a-z]{3}_[0-9a-f]{32}$")  # 合法子表命名格式


def test_tdengine_stable_constants_and_byte_limits() -> None:
    """验证 TDengine 超级表名、前缀与单行字节上限常量契约。"""
    assert TDENGINE_POINT_HISTORY_STABLE == "collect_point_history"
    assert TDENGINE_DATASET_RECORDS_STABLE == "platform_dataset_records"
    assert POINT_SUBTABLE_PREFIX == "cph_"
    assert DATASET_SUBTABLE_PREFIX == "pdr_"
    assert TDENGINE_VALUE_TEXT_MAX_BYTES == 65_000
    assert TDENGINE_DATASET_PAYLOAD_MAX_BYTES == 64_000


def test_point_subtable_name_is_deterministic_and_case_sensitive() -> None:
    """验证点位子表名具备确定性、大小写敏感性与全字符安全兼容性。"""
    source_one = UUID("11111111-1111-7111-8111-111111111111")
    source_two = UUID("22222222-2222-7222-8222-222222222222")

    first = point_subtable_name(source_one, "Temp1")
    second = point_subtable_name(source_one, "Temp1")
    lower = point_subtable_name(source_one, "temp1")
    other_source = point_subtable_name(source_two, "Temp1")
    special = point_subtable_name(
        source_one, "ns=2;s=车间#1/空调(东)-状态.温度" * 10
    )

    assert first == second
    assert first != lower
    assert first != other_source
    assert len(first) == 36
    assert len(special) == 36
    assert _SUBTABLE_PATTERN.fullmatch(first) is not None
    assert _SUBTABLE_PATTERN.fullmatch(special) is not None
    assert first.startswith(POINT_SUBTABLE_PREFIX)


def test_point_subtable_name_rejects_empty_point_code() -> None:
    """验证空点位编码抛出 InvalidNodeKey 异常。"""
    source = UUID("11111111-1111-7111-8111-111111111111")
    with pytest.raises(InvalidNodeKey, match="point_code"):
        point_subtable_name(source, "")


def test_dataset_subtable_name_is_bijective_with_table_id() -> None:
    """验证台账子表名与台账 UUID 构成 36 字符无碰撞双射。"""
    table_one = UUID("aaaaaaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee")
    table_two = UUID("aaaaaaaa-bbbb-7ccc-8ddd-eeeeeeeeeeef")

    name_one = dataset_subtable_name(table_one)
    name_two = dataset_subtable_name(table_two)

    assert name_one == f"pdr_{table_one.hex}"
    assert name_one != name_two
    assert len(name_one) == 36
    assert _SUBTABLE_PATTERN.fullmatch(name_one) is not None
    assert name_one.startswith(DATASET_SUBTABLE_PREFIX)

"""验证归档准入规则：首值、心跳到期、超死区、质量翻转及心跳补发判定。

设计背景见 COLLECT_DESIGN.md §4.3。
"""

from typing import Any
from uuid import UUID

import pytest

from collector_server.apps.collect.archive.admission import (
    AdmissionGate,
    ArchivePolicy,
    is_beyond_deadband,
    policies_of,
)

SOURCE_ID = UUID("0192f000-0000-7000-8000-000000000001")  # 测试数据源标识
TS_MS = 1_767_323_045_000  # 测试固定毫秒时间戳
KEY = (SOURCE_ID, "outlet_temp")  # 测试点位键
HEARTBEAT_MS = 2_000  # 测试心跳间隔毫秒数


def _gate() -> AdmissionGate:
    """创建时钟固定在测试基准时刻的准入对象。"""
    return AdmissionGate(clock=lambda: TS_MS)


def test_the_first_reading_of_a_point_is_always_archived() -> None:
    """验证点位的首条读数始终通过准入。"""
    gate = _gate()
    assert gate.admit(KEY, ArchivePolicy(), (21.5, TS_MS, "good")) == (
        21.5,
        TS_MS,
        "good",
    )


def test_an_unchanged_reading_is_not_archived_again() -> None:
    """验证未发生变化的重复读数不会再次准入。"""
    gate = _gate()
    gate.admit(KEY, ArchivePolicy(), (21.5, TS_MS, "good"))
    later = gate.admit(KEY, ArchivePolicy(), (21.5, TS_MS + 1000, "good"))
    assert later is None


def test_a_change_within_the_deadband_is_not_archived() -> None:
    """验证死区范围内的数值波动不会触发归档。"""
    gate = _gate()
    policy = ArchivePolicy(deadband=0.5)
    gate.admit(KEY, policy, (21.5, TS_MS, "good"))
    assert gate.admit(KEY, policy, (21.9, TS_MS + 1000, "good")) is None


def test_a_change_beyond_the_deadband_is_archived() -> None:
    """验证超过死区的数值变化会触发归档。"""
    gate = _gate()
    policy = ArchivePolicy(deadband=0.5)
    gate.admit(KEY, policy, (21.5, TS_MS, "good"))
    assert gate.admit(KEY, policy, (22.1, TS_MS + 1000, "good")) == (
        22.1,
        TS_MS + 1000,
        "good",
    )


def test_the_deadband_is_measured_against_the_last_archived_value() -> None:
    """验证死区变化量始终相对上一条已归档值计算。"""
    gate = _gate()
    policy = ArchivePolicy(deadband=2.0)
    gate.admit(KEY, policy, (20.0, TS_MS, "good"))
    for step in range(1, 4):
        gate.admit(KEY, policy, (20.0 + 0.4 * step, TS_MS + step, "good"))
    assert gate.admit(KEY, policy, (22.1, TS_MS + 9, "good")) == (
        22.1,
        TS_MS + 9,
        "good",
    )


def test_the_heartbeat_archives_a_value_that_never_changes() -> None:
    """验证达到最大间隔后静止值会触发心跳归档。"""
    gate = _gate()
    policy = ArchivePolicy(max_interval_ms=60_000)
    gate.admit(KEY, policy, (21.5, TS_MS, "good"))
    assert gate.admit(KEY, policy, (21.5, TS_MS + 60_000, "good")) == (
        21.5,
        TS_MS + 60_000,
        "good",
    )


def test_without_a_heartbeat_a_held_value_is_archived_once() -> None:
    """验证未启用心跳时保持不变的值仅归档一次。"""
    gate = _gate()
    policy = ArchivePolicy(max_interval_ms=0)
    gate.admit(KEY, policy, (21.5, TS_MS, "good"))
    assert gate.admit(KEY, policy, (21.5, TS_MS + 86_400_000, "good")) is None


def test_a_quality_flip_is_archived_even_when_the_value_holds() -> None:
    """验证数值不变但质量变化时仍会触发归档。"""
    gate = _gate()
    gate.admit(KEY, ArchivePolicy(), (21.5, TS_MS, "good"))
    assert gate.admit(KEY, ArchivePolicy(), (21.5, TS_MS + 1, "bad")) == (
        21.5,
        TS_MS + 1,
        "bad",
    )


def test_a_point_with_archiving_off_never_gets_in() -> None:
    """验证禁用归档的点位不会通过准入。"""
    gate = _gate()
    policy = ArchivePolicy(archive_enabled=False)
    assert gate.admit(KEY, policy, (21.5, TS_MS, "good")) is None


def test_dropping_a_point_from_the_plan_drops_its_baseline() -> None:
    """验证从计划移除的点位会同步清理其归档基线。"""
    gate = _gate()
    gate.admit(KEY, ArchivePolicy(), (21.5, TS_MS, "good"))
    gate.retain(frozenset())
    assert gate.size() == 0


def test_a_point_that_comes_back_starts_from_a_first_value_again() -> None:
    """验证重新加入计划的点位会按首条读数重新准入。"""
    gate = _gate()
    gate.admit(KEY, ArchivePolicy(), (21.5, TS_MS, "good"))
    gate.retain(frozenset())
    assert gate.admit(KEY, ArchivePolicy(), (21.5, TS_MS + 1, "good")) == (
        21.5,
        TS_MS + 1,
        "good",
    )


def test_a_baseline_still_in_the_plan_survives_a_refresh() -> None:
    """验证仍在计划内的点位基线在刷新后得以保留。"""
    gate = _gate()
    gate.admit(KEY, ArchivePolicy(), (21.5, TS_MS, "good"))
    gate.retain(frozenset({KEY}))
    assert gate.size() == 1


def test_the_gate_forgets_a_sighting_with_the_point() -> None:
    """验证移除点位时会一并清除其心跳观测状态。"""
    gate = _gate()
    policy = ArchivePolicy(max_interval_ms=HEARTBEAT_MS)
    gate.admit(KEY, policy, (21.5, TS_MS, "good"))
    gate.retain(frozenset())
    assert gate.heartbeat(KEY, policy, TS_MS + HEARTBEAT_MS) is None


def test_the_gate_does_not_heartbeat_before_the_interval_is_up() -> None:
    """验证未到达心跳周期前不会生成补发记录。"""
    gate = _gate()
    policy = ArchivePolicy(max_interval_ms=HEARTBEAT_MS)
    gate.admit(KEY, policy, (21.5, TS_MS, "good"))
    assert gate.heartbeat(KEY, policy, TS_MS + HEARTBEAT_MS - 1) is None


def test_the_gate_heartbeats_on_the_grid_once_the_interval_is_up() -> None:
    """验证到期后按固定网格时刻生成心跳补发记录。"""
    gate = _gate()
    policy = ArchivePolicy(max_interval_ms=HEARTBEAT_MS)
    gate.admit(KEY, policy, (21.5, TS_MS, "good"))
    assert gate.heartbeat(KEY, policy, TS_MS + HEARTBEAT_MS + 300) == (
        21.5,
        TS_MS + HEARTBEAT_MS,
        "good",
    )


def test_a_forgotten_sighting_blocks_the_heartbeat_but_keeps_the_baseline() -> (
    None
):
    """验证仅清除观测状态会阻止心跳但保留去重基线。"""
    gate = _gate()
    policy = ArchivePolicy(max_interval_ms=HEARTBEAT_MS)
    gate.admit(KEY, policy, (21.5, TS_MS, "good"))
    gate.forget_seen(KEY)
    assert gate.heartbeat(KEY, policy, TS_MS + HEARTBEAT_MS) is None
    assert gate.size() == 1
    assert gate.admit(KEY, policy, (21.5, TS_MS + 10, "good")) is None


@pytest.mark.parametrize(
    ("previous", "value", "is_expected"),
    [
        (True, False, True),
        (True, True, False),
        # 1.0 与 True 落库后是同一行（split_value 把 True 编成 1.0），
        # 所以这一步不该产生新历史
        (1.0, True, False),
        ("running", "stopped", True),
        ("running", "running", False),
        (None, 1.0, True),
    ],
    ids=[
        "bool-flip",
        "bool-hold",
        "bool-equals-number",
        "text-changed",
        "text-held",
        "none-to-number",
    ],
)
def test_non_numeric_values_compare_by_equality(
    previous: object, value: object, is_expected: bool
) -> None:
    """验证非数值类型按相等性判定是否超出死区。

    Args: previous, value, is_expected。
    """
    assert is_beyond_deadband(previous, value, 10.0) is is_expected


NAN = float("nan")  # 非数值浮点测试常量
INF = float("inf")  # 正无穷浮点测试常量


@pytest.mark.parametrize(
    ("previous", "value", "is_expected"),
    [
        (NAN, 1.0, True),
        (1.0, NAN, True),
        (NAN, NAN, False),
        (INF, INF, False),
        (INF, 1.0, True),
    ],
    ids=[
        "nan-to-number",
        "number-to-nan",
        "nan-held",
        "inf-held",
        "inf-to-number",
    ],
)
def test_non_finite_readings_count_as_changes(
    previous: float, value: float, is_expected: bool
) -> None:
    """验证非有限浮点数与普通数值互切视为有效变化。

    Args: previous, value, is_expected。
    """
    assert is_beyond_deadband(previous, value, 0.5) is is_expected


def test_a_real_reading_after_a_nan_baseline_is_archived() -> None:
    """验证非数值基线之后的正常读数会被归档。"""
    gate = _gate()
    policy = ArchivePolicy(deadband=0.5)
    gate.admit(KEY, policy, (NAN, TS_MS, "good"))
    assert gate.admit(KEY, policy, (5.0, TS_MS + 1000, "good")) == (
        5.0,
        TS_MS + 1000,
        "good",
    )


def test_the_plan_becomes_a_flat_table_keyed_by_point(
    build_plan: Any, build_source: Any, build_point: Any
) -> None:
    """验证采集计划会展平为按点位索引的归档策略映射。

    Args: build_plan, build_source, build_point。
    """
    plan = build_plan(
        sources=(
            build_source(
                points=(
                    build_point("outlet_temp", deadband=0.5),
                    build_point("inlet_temp", archive_enabled=False),
                )
            ),
        )
    )
    assert policies_of(plan)[(SOURCE_ID, "outlet_temp")] == ArchivePolicy(
        archive_enabled=True, deadband=0.5, max_interval_ms=0
    )


@pytest.mark.parametrize(
    ("previous", "value", "deadband", "is_expected"),
    [
        (1 << 53, (1 << 53) + 1, 0.0, True),
        ((1 << 63) - 2, (1 << 63) - 1, 0.0, True),
        ((1 << 64) - 2, (1 << 64) - 1, 0.5, True),
        ((1 << 64) - 1, (1 << 64) - 1, 0.0, False),
        (10**400, 10**400 + 1, 0.5, True),
        (10**400, 1.0, 0.5, True),
        ((1 << 53) + 1, float(1 << 53), 0.0, True),
    ],
    ids=[
        "beyond-2^53",
        "int64-max-step",
        "uint64-max-step",
        "uint64-unchanged",
        "huge-int-no-overflow",
        "huge-int-vs-float",
        "int64-vs-float64",
    ],
)
def test_large_integers_keep_exact_deadband_comparison(
    previous: object, value: object, deadband: float, is_expected: bool
) -> None:
    """验证大整数与浮点数间死区比较保持精确判定。

    Args: previous, value, deadband, is_expected。
    """
    assert is_beyond_deadband(previous, value, deadband) is is_expected


def test_admission_gate_records_int64_increment_beyond_float64_precision() -> (
    None
):
    """验证准入器可识别超出双精度范围的整数递增变化。"""
    gate = _gate()
    policy = ArchivePolicy(deadband=0.0)
    first = (1 << 63) - 2
    second = (1 << 63) - 1
    assert gate.admit(KEY, policy, (first, TS_MS, "good")) == (
        first,
        TS_MS,
        "good",
    )
    assert gate.admit(KEY, policy, (second, TS_MS + 1000, "good")) == (
        second,
        TS_MS + 1000,
        "good",
    )

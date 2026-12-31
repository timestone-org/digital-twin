"""验证空调开机抽取分片切分与读写区间契约。"""

from datetime import UTC, datetime

import pytest

from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_shards import (
    month_start,
    next_month_start,
    plan_months,
    shard_range,
)

RULES = ExtractionRules()  # 默认抽取规则
WINDOW_START = datetime(2026, 1, 1, tzinfo=UTC)  # 测试窗口起始时刻
WINDOW_END = datetime(2026, 4, 1, tzinfo=UTC)  # 测试窗口结束时刻


def test_the_plan_covers_every_month_the_window_touches() -> None:
    """验证分片计划覆盖窗口触及的全部月份。"""
    assert plan_months(
        datetime(2026, 1, 20, tzinfo=UTC), datetime(2026, 3, 5, tzinfo=UTC)
    ) == ["2026-01", "2026-02", "2026-03"]


def test_a_window_ending_exactly_on_a_month_boundary_adds_no_empty_shard() -> (
    None
):
    """验证窗口结束在月初时不生成多余空分片。"""
    assert plan_months(WINDOW_START, datetime(2026, 2, 1, tzinfo=UTC)) == [
        "2026-01"
    ]


@pytest.mark.parametrize(
    ("start", "end"),
    [
        (WINDOW_START, WINDOW_START),
        (WINDOW_END, WINDOW_START),
    ],
    ids=["empty", "inverted"],
)
def test_an_empty_or_inverted_window_plans_nothing(
    start: datetime, end: datetime
) -> None:
    """验证空区间或倒置区间不产生分片。Args: start, end。"""
    assert plan_months(start, end) == []


def test_the_plan_crosses_a_year_boundary() -> None:
    """验证分片计划支持跨年月份进位。"""
    assert plan_months(
        datetime(2025, 12, 10, tzinfo=UTC), datetime(2026, 1, 10, tzinfo=UTC)
    ) == ["2025-12", "2026-01"]


def test_a_month_key_opens_at_its_first_utc_instant() -> None:
    """验证月份键解析为月初 UTC 时刻。"""
    assert month_start("2026-07") == datetime(2026, 7, 1, tzinfo=UTC)


def test_december_rolls_into_the_next_january() -> None:
    """验证十二月的下月初进位到次年一月。"""
    assert next_month_start(datetime(2026, 12, 1, tzinfo=UTC)) == datetime(
        2027, 1, 1, tzinfo=UTC
    )


def test_a_shard_owns_exactly_its_own_month() -> None:
    """验证分片归属区间为左闭右开的当月范围。"""
    window = shard_range(
        "2026-02",
        window_start=WINDOW_START,
        window_end=WINDOW_END,
        rules=RULES,
    )
    assert window.write_start == datetime(2026, 2, 1, tzinfo=UTC)
    assert window.write_end == datetime(2026, 3, 1, tzinfo=UTC)
    assert window.owns(datetime(2026, 2, 1, tzinfo=UTC)) is True
    assert window.owns(datetime(2026, 2, 28, 23, 59, tzinfo=UTC)) is True
    assert window.owns(datetime(2026, 3, 1, tzinfo=UTC)) is False
    assert window.owns(datetime(2026, 1, 31, 23, 59, tzinfo=UTC)) is False


def test_the_read_window_overruns_both_ends() -> None:
    """验证读取窗口在分片两端按规则向外扩展。"""
    window = shard_range(
        "2026-02",
        window_start=WINDOW_START,
        window_end=WINDOW_END,
        rules=RULES,
    )
    assert window.read_start == datetime(2026, 1, 31, 12, 0, tzinfo=UTC)
    assert window.read_end == datetime(2026, 3, 1, 1, 40, tzinfo=UTC)


def test_the_read_overrun_follows_the_rules_not_a_constant() -> None:
    """验证读取窗口扩展幅度随抽取规则动态变化。"""
    window = shard_range(
        "2026-02",
        window_start=WINDOW_START,
        window_end=WINDOW_END,
        rules=ExtractionRules(
            cold_off_minutes=45,
            compliance_cap_minutes=200,
            idle_lookback_minutes=60,
        ),
    )
    assert window.read_start == datetime(2026, 1, 31, 23, 0, tzinfo=UTC)
    assert window.read_end == datetime(2026, 3, 1, 3, 20, tzinfo=UTC)


def test_the_read_lookback_takes_the_larger_of_the_two() -> None:
    """验证读取回看宽度至少覆盖冷启动门槛。"""
    window = shard_range(
        "2026-02",
        window_start=WINDOW_START,
        window_end=WINDOW_END,
        rules=ExtractionRules(cold_off_minutes=45, idle_lookback_minutes=10),
    )
    assert window.read_start == datetime(2026, 1, 31, 23, 15, tzinfo=UTC)


def test_the_shard_is_clamped_to_the_batch_window() -> None:
    """验证分片归属区间被裁剪在批次窗口范围内。"""
    window = shard_range(
        "2026-01",
        window_start=datetime(2026, 1, 20, 8, 0, tzinfo=UTC),
        window_end=datetime(2026, 1, 25, 8, 0, tzinfo=UTC),
        rules=RULES,
    )
    assert window.write_start == datetime(2026, 1, 20, 8, 0, tzinfo=UTC)
    assert window.write_end == datetime(2026, 1, 25, 8, 0, tzinfo=UTC)


def test_adjacent_shards_tile_the_window_without_gap_or_overlap() -> None:
    """验证相邻分片的归属区间首尾相接且无重叠空隙。"""
    ranges = [
        shard_range(
            month,
            window_start=WINDOW_START,
            window_end=WINDOW_END,
            rules=RULES,
        )
        for month in plan_months(WINDOW_START, WINDOW_END)
    ]
    assert [item.write_start for item in ranges] == [
        datetime(2026, 1, 1, tzinfo=UTC),
        datetime(2026, 2, 1, tzinfo=UTC),
        datetime(2026, 3, 1, tzinfo=UTC),
    ]
    assert [item.write_end for item in ranges[:-1]] == [
        ranges[1].write_start,
        ranges[2].write_start,
    ]
    assert ranges[-1].write_end == WINDOW_END

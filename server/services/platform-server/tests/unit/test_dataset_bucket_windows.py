"""验证夏令时桶身份、取数边界与已关闭水位规则。"""

from datetime import UTC, datetime

import pytest

from platform_server.apps.dataset.models import DatasetTable
from platform_server.apps.dataset.services.collect_run import (
    RunLimits,
    _window_of,
)

NEW_YORK = "America/New_York"  # 测试夏令时时区


def aggregate_table(interval_ms: int) -> DatasetTable:
    """构造按指定周期聚合的测试台账。Args: interval_ms。"""
    return DatasetTable(
        collect_mode="aggregate",
        collect_interval_ms=interval_ms,
        is_enabled=True,
        last_collected_ts=None,
    )


@pytest.mark.parametrize(
    "interval_ms", [1_000, 1_500, 11_000, 60_000, 780_000, 3_600_000]
)
def test_a_spring_pass_never_reads_the_open_or_future_sample_window(
    interval_ms: int,
) -> None:
    """验证春季夏令时窗口不包含未关闭或未来采样范围。Args: interval_ms。"""
    now = datetime(2026, 3, 8, 7, 5, tzinfo=UTC)
    window = _window_of(
        aggregate_table(interval_ms),
        now=now,
        timezone=NEW_YORK,
        limits=RunLimits(recompute_tail_buckets=0, max_buckets_per_tick=240),
    )
    assert window is not None
    assert window.range_end <= now
    assert window.starts == tuple(sorted(set(window.starts)))


def test_the_spring_ghost_watermark_is_an_identity_and_is_not_realigned() -> (
    None
):
    """验证春季缺口水位被视为合法桶身份而不被重对齐。"""
    table = aggregate_table(11_000)
    watermark = datetime(2026, 3, 8, 7, 59, 50, tzinfo=UTC)
    table.last_collected_ts = watermark
    window = _window_of(
        table,
        now=datetime(2026, 3, 8, 8, 2, tzinfo=UTC),
        timezone=NEW_YORK,
        limits=RunLimits(recompute_tail_buckets=1, max_buckets_per_tick=3),
    )
    assert window is not None
    assert window.starts[0] == watermark
    assert window.starts == tuple(sorted(set(window.starts)))


def test_the_first_autumn_occurrence_does_not_close_the_repeated_hour() -> None:
    """验证秋季重复小时的首次出现不提前关闭该桶。"""
    now = datetime(2026, 11, 1, 5, 45, tzinfo=UTC)
    window = _window_of(
        aggregate_table(3_600_000),
        now=now,
        timezone=NEW_YORK,
        limits=RunLimits(recompute_tail_buckets=0, max_buckets_per_tick=240),
    )
    assert window is not None
    assert window.starts == (datetime(2026, 11, 1, 4, 0, tzinfo=UTC),)
    assert window.range_end == datetime(2026, 11, 1, 5, 0, tzinfo=UTC)


def test_an_off_grid_watermark_resumes_on_the_floor() -> None:
    """验证不在当前网格上的旧水位会向下对齐后继续采集。"""
    table = aggregate_table(3_600_000)
    table.last_collected_ts = datetime(2026, 8, 24, 2, 15, tzinfo=UTC)
    window = _window_of(
        table,
        now=datetime(2026, 8, 24, 5, 30, tzinfo=UTC),
        timezone="Asia/Shanghai",
        limits=RunLimits(recompute_tail_buckets=1, max_buckets_per_tick=240),
    )
    assert window is not None
    assert window.starts[0] == datetime(2026, 8, 24, 2, 0, tzinfo=UTC)
    assert window.starts[-1] == datetime(2026, 8, 24, 4, 0, tzinfo=UTC)


def test_a_tick_cap_not_above_the_tail_still_moves_the_watermark_forward() -> (
    None
):
    """验证单拍上限不大于尾部重算格数时水位仍能推进。"""
    table = aggregate_table(60_000)
    watermark = datetime(2026, 8, 24, 2, 32, tzinfo=UTC)
    table.last_collected_ts = watermark
    window = _window_of(
        table,
        now=datetime(2026, 8, 24, 5, 30, tzinfo=UTC),
        timezone="Asia/Shanghai",
        limits=RunLimits(recompute_tail_buckets=3, max_buckets_per_tick=1),
    )
    assert window is not None
    assert window.starts[-1] > watermark

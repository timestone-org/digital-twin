"""验证回填计划的桶对齐、边界裁剪说明与批次切分行为。"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest

from platform_server.apps.dataset.errors import DatasetBackfillInvalid
from platform_server.apps.dataset.models import DatasetTable
from platform_server.apps.dataset.services.backfill_plan import (
    BATCH_BUCKETS,
    RAW_PATH,
    BucketGrid,
    PlanLimits,
    batch_window,
    grid_of,
    guard_bucket,
    plan_backfill,
    retention_floor,
    slice_batches,
)

SHANGHAI = "Asia/Shanghai"  # 测试业务时区
HOUR = timedelta(hours=1)  # 一小时时间跨度
HOUR_MS = 3_600_000  # 一小时毫秒数
NOW = datetime(2026, 8, 24, 5, 30, tzinfo=UTC)  # 基准当前时刻
CLOSED = datetime(2026, 8, 24, 4, 0, tzinfo=UTC)  # 最新已关闭小时桶


def a_table(**overrides: object) -> DatasetTable:
    """构造按小时聚合并已启用的测试台账。Args: overrides。"""
    table = DatasetTable()
    table.id = uuid.UUID("0192f0c0-0000-7000-8000-0000000000aa")
    table.code = "shift_output"
    table.name = "班次产量"
    table.collect_mode = "aggregate"
    table.collect_interval_ms = HOUR_MS
    table.is_enabled = True
    table.last_collected_ts = None
    for key, value in overrides.items():
        setattr(table, key, value)
    return table


def limits(**overrides: object) -> PlanLimits:
    """构造默认不触发额外裁剪的计划限制。Args: overrides。"""
    base: dict[str, object] = {
        "timezone": SHANGHAI,
        "retention_days": None,
        "recompute_tail_buckets": 2,
    }
    base.update(overrides)
    return PlanLimits(**base)  # pyright: ignore[reportArgumentType]


def grid() -> BucketGrid:
    """构造测试用小时桶网格。"""
    return grid_of(a_table(), SHANGHAI)


def test_the_range_is_snapped_onto_the_bucket_grid() -> None:
    """验证回填区间两端会对齐到所属桶起点。"""
    plan = plan_backfill(
        a_table(),
        since=datetime(2026, 8, 20, 1, 17, tzinfo=UTC),
        until=datetime(2026, 8, 20, 6, 42, tzinfo=UTC),
        now=NOW,
        limits=limits(),
    )

    assert plan.first == datetime(2026, 8, 20, 1, 0, tzinfo=UTC)
    assert plan.last == datetime(2026, 8, 20, 6, 0, tzinfo=UTC)
    assert plan.total_buckets == 6
    assert plan.is_clamped is False


def test_both_ends_in_one_bucket_means_exactly_that_bucket() -> None:
    """验证起止落在同一桶时仅计划该单桶。"""
    plan = plan_backfill(
        a_table(),
        since=CLOSED - 5 * HOUR,
        until=CLOSED - 5 * HOUR,
        now=NOW,
        limits=limits(),
    )

    assert plan.total_buckets == 1
    assert plan.first == plan.last == CLOSED - 5 * HOUR


def test_a_backwards_range_is_rejected() -> None:
    """验证结束早于开始的区间会被拒绝。"""
    with pytest.raises(DatasetBackfillInvalid):
        plan_backfill(
            a_table(),
            since=NOW,
            until=NOW - HOUR,
            now=NOW,
            limits=limits(),
        )


def test_the_raw_path_is_always_said_out_loud() -> None:
    """验证回填计划始终记录原始表路径且不视作裁剪。"""
    plan = plan_backfill(
        a_table(),
        since=CLOSED - 5 * HOUR,
        until=CLOSED - 4 * HOUR,
        now=NOW,
        limits=limits(),
    )

    assert RAW_PATH == "raw"
    assert any("原始表" in note for note in plan.notes)
    assert plan.is_clamped is False


def test_the_retention_floor_rounds_the_boundary_bucket_up() -> None:
    """验证保留期下界会对跨边界桶向上取整。"""
    floor = retention_floor(
        grid(), now=datetime(2026, 8, 24, 5, 30, tzinfo=UTC), retention_days=1
    )

    assert floor == datetime(2026, 8, 23, 6, 0, tzinfo=UTC)


def test_a_floor_that_lands_exactly_on_a_bucket_start_is_kept() -> None:
    """验证恰落在桶起点的保留期下界会被原样保留。"""
    floor = retention_floor(
        grid(), now=datetime(2026, 8, 24, 5, 0, tzinfo=UTC), retention_days=1
    )

    assert floor == datetime(2026, 8, 23, 5, 0, tzinfo=UTC)


def test_points_kept_forever_leave_no_floor_at_all() -> None:
    """验证永久保留时不生成保留期下界。"""
    assert retention_floor(grid(), now=NOW, retention_days=None) is None


def test_a_start_before_the_retention_floor_is_lifted_and_explained() -> None:
    """验证早于保留期下界的起始时间会被抬升并附带说明。"""
    plan = plan_backfill(
        a_table(),
        since=NOW - timedelta(days=30),
        until=CLOSED - 5 * HOUR,
        now=NOW,
        limits=limits(retention_days=2),
    )

    assert plan.first == datetime(2026, 8, 22, 6, 0, tzinfo=UTC)
    assert plan.is_clamped is True
    assert any("保留期（2 天）" in note for note in plan.notes)


def test_the_tail_the_collector_still_rewrites_is_left_alone() -> None:
    """验证回填右界会避让采集器尾部重算区间并附带说明。"""
    plan = plan_backfill(
        a_table(last_collected_ts=CLOSED),
        since=CLOSED - 10 * HOUR,
        until=NOW,
        now=NOW,
        limits=limits(),
    )

    assert plan.last == CLOSED - 2 * HOUR
    assert plan.is_clamped is True
    assert any("向前采集器" in note for note in plan.notes)


def test_the_guard_follows_a_watermark_that_lags_behind() -> None:
    """验证避让边界跟随滞后水位而非当前时间计算。"""
    stale = CLOSED - timedelta(days=3)

    guard = guard_bucket(
        grid(), a_table(last_collected_ts=stale), now=NOW, tail=2
    )

    assert guard == stale - 2 * HOUR


def test_a_manual_table_may_be_backfilled_up_to_the_last_closed_bucket() -> (
    None
):
    """验证手工台账的右界可达最后一个已关闭桶。"""
    guard = guard_bucket(
        grid(), a_table(collect_mode="manual"), now=NOW, tail=2
    )

    assert guard == CLOSED


def test_a_disabled_table_is_treated_the_same_as_a_manual_one() -> None:
    """验证停用台账的右界规则与手工台账一致。"""
    guard = guard_bucket(grid(), a_table(is_enabled=False), now=NOW, tail=2)

    assert guard == CLOSED


def test_a_range_entirely_inside_the_collector_tail_is_rejected() -> None:
    """验证完全落入采集器尾部避让区的区间会被拒绝。"""
    with pytest.raises(DatasetBackfillInvalid):
        plan_backfill(
            a_table(last_collected_ts=CLOSED),
            since=CLOSED - HOUR,
            until=NOW,
            now=NOW,
            limits=limits(),
        )


def test_too_many_buckets_keeps_the_newer_end_and_says_so() -> None:
    """验证超出桶数上限时保留较新区间并附带说明。"""
    plan = plan_backfill(
        a_table(),
        since=CLOSED - 100 * HOUR,
        until=CLOSED - 90 * HOUR,
        now=NOW,
        limits=limits(max_buckets=4),
    )

    assert plan.total_buckets == 4
    assert plan.last == CLOSED - 90 * HOUR
    assert plan.first == CLOSED - 93 * HOUR
    assert plan.is_clamped is True
    assert any("最多 4 个桶" in note for note in plan.notes)


def test_all_three_clamps_can_fire_at_once() -> None:
    """验证保留期、尾部避让与桶数上限可同时触发并记录全部说明。"""
    plan = plan_backfill(
        a_table(last_collected_ts=CLOSED),
        since=NOW - timedelta(days=90),
        until=NOW,
        now=NOW,
        limits=limits(retention_days=30, max_buckets=5),
    )

    assert plan.total_buckets == 5
    assert plan.is_clamped is True
    assert len(plan.notes) == 4


def test_batches_tile_the_whole_range_without_gap_or_overlap() -> None:
    """验证切分批次连续覆盖整个计划区间且无缺口重叠。"""
    plan = plan_backfill(
        a_table(),
        since=CLOSED - timedelta(hours=BATCH_BUCKETS + 5),
        until=CLOSED - 3 * HOUR,
        now=NOW,
        limits=limits(),
    )

    batches = tuple(slice_batches(plan))

    assert sum(batch.count for batch in batches) == plan.total_buckets
    assert batches[0].first == plan.first
    assert batches[-1].last == plan.last
    assert [batch.count for batch in batches] == [BATCH_BUCKETS, 3]
    assert batches[1].first == batches[0].last + HOUR


def test_a_single_short_batch_counts_its_own_buckets() -> None:
    """验证单个不足整批的区间正确统计桶数与起点序列。"""
    plan = plan_backfill(
        a_table(),
        since=CLOSED - 9 * HOUR,
        until=CLOSED - 5 * HOUR,
        now=NOW,
        limits=limits(),
    )

    batches = tuple(slice_batches(plan))

    assert len(batches) == 1
    assert batches[0].count == 5
    assert batch_window(plan, batches[0]).starts == (
        CLOSED - 9 * HOUR,
        CLOSED - 8 * HOUR,
        CLOSED - 7 * HOUR,
        CLOSED - 6 * HOUR,
        CLOSED - 5 * HOUR,
    )


def test_a_spring_span_keeps_its_sparse_reachable_identities() -> None:
    """验证春季夏令时跨度保留稀疏可达桶身份。"""
    plan = plan_backfill(
        a_table(collect_mode="manual", collect_interval_ms=11_000),
        since=datetime(2026, 3, 8, 7, 0, tzinfo=UTC),
        until=datetime(2026, 3, 8, 7, 1, tzinfo=UTC),
        now=datetime(2026, 3, 8, 9, 0, tzinfo=UTC),
        limits=PlanLimits(
            timezone="America/New_York",
            retention_days=None,
            recompute_tail_buckets=0,
        ),
    )
    found = tuple(
        bucket
        for batch in slice_batches(plan)
        for bucket in batch_window(plan, batch).starts
    )
    assert found == (
        datetime(2026, 3, 8, 7, 0, 1, tzinfo=UTC),
        datetime(2026, 3, 8, 7, 0, 12, tzinfo=UTC),
        datetime(2026, 3, 8, 7, 0, 23, tzinfo=UTC),
        datetime(2026, 3, 8, 7, 0, 34, tzinfo=UTC),
        datetime(2026, 3, 8, 7, 0, 45, tzinfo=UTC),
        datetime(2026, 3, 8, 7, 0, 56, tzinfo=UTC),
        datetime(2026, 3, 8, 7, 59, 50, tzinfo=UTC),
    )
    assert plan.total_buckets == len(found)


def test_spring_batch_counts_match_distinct_ordered_windows() -> None:
    """验证春季夏令时批次计数与去重有序窗口一致。"""
    plan = plan_backfill(
        a_table(collect_mode="manual", collect_interval_ms=11_000),
        since=datetime(2026, 3, 8, 6, 0, tzinfo=UTC),
        until=datetime(2026, 3, 8, 8, 0, tzinfo=UTC),
        now=datetime(2026, 3, 8, 9, 0, tzinfo=UTC),
        limits=PlanLimits(
            timezone="America/New_York",
            retention_days=None,
            recompute_tail_buckets=0,
        ),
    )
    batches = tuple(slice_batches(plan))
    windows = [batch_window(plan, batch).starts for batch in batches]
    found = tuple(bucket for starts in windows for bucket in starts)
    assert found == tuple(sorted(set(found)))
    assert (
        sum(batch.count for batch in batches)
        == len(found)
        == plan.total_buckets
    )
    assert all(
        batch.count == len(starts)
        for batch, starts in zip(batches, windows, strict=True)
    )


def test_retention_keeps_complete_spring_cells_and_excludes_partial_ghost() -> (
    None
):
    """验证保留期裁剪保留完整春季桶并排除不完整缺口桶。"""
    cutoff = datetime(2026, 3, 8, 7, 0, 0, 500_000, tzinfo=UTC)
    plan = plan_backfill(
        a_table(collect_mode="manual", collect_interval_ms=11_000),
        since=cutoff,
        until=datetime(2026, 3, 8, 7, 1, tzinfo=UTC),
        now=cutoff + timedelta(days=1),
        limits=PlanLimits(
            timezone="America/New_York",
            retention_days=1,
            recompute_tail_buckets=0,
        ),
    )
    found = tuple(
        bucket
        for batch in slice_batches(plan)
        for bucket in batch_window(plan, batch).starts
    )
    assert plan.first == datetime(2026, 3, 8, 7, 0, 1, tzinfo=UTC)
    assert datetime(2026, 3, 8, 7, 59, 50, tzinfo=UTC) not in found
    assert plan.total_buckets == 6
    assert plan.is_clamped


def test_retention_requires_both_autumn_occurrences_to_be_complete() -> None:
    """验证秋季重复时刻需两次出现均完整才予以保留。"""
    cutoff = datetime(2026, 11, 1, 5, 30, tzinfo=UTC)
    plan = plan_backfill(
        a_table(collect_mode="manual", collect_interval_ms=60_000),
        since=datetime(2026, 11, 1, 6, 29, tzinfo=UTC),
        until=datetime(2026, 11, 1, 6, 30, tzinfo=UTC),
        now=cutoff + timedelta(days=1),
        limits=PlanLimits(
            timezone="America/New_York",
            retention_days=1,
            recompute_tail_buckets=0,
        ),
    )
    assert plan.first == plan.last == datetime(2026, 11, 1, 6, 30, tzinfo=UTC)
    assert plan.total_buckets == 1
    assert plan.is_clamped


def test_naive_backfill_request_keeps_the_existing_utc_interpretation() -> None:
    """验证无时区回填请求按 UTC 时间解释。"""
    plan = plan_backfill(
        a_table(collect_mode="manual"),
        since=CLOSED.replace(tzinfo=None),
        until=CLOSED.replace(tzinfo=None),
        now=NOW.replace(tzinfo=None),
        limits=limits(),
    )
    assert plan.first == plan.last == CLOSED


def test_extreme_request_is_limited_before_transition_scanning() -> None:
    """验证极端时间跨度请求在扫描前受上限约束。"""
    plan = plan_backfill(
        a_table(collect_mode="manual", collect_interval_ms=1000),
        since=datetime.min.replace(tzinfo=UTC),
        until=datetime.max.replace(tzinfo=UTC),
        now=NOW,
        limits=limits(max_buckets=4),
    )
    assert plan.total_buckets == 4
    assert plan.last == datetime(2026, 8, 24, 5, 29, 59, tzinfo=UTC)
    assert plan.first == plan.last - timedelta(seconds=3)
    assert any("最多 4 个桶" in note for note in plan.notes)


def test_bounded_request_keeps_the_tail_before_a_stale_guard() -> None:
    """验证受限请求在滞后水位避让前保留尾部区间。"""
    watermark = datetime(2020, 1, 1, tzinfo=UTC)
    plan = plan_backfill(
        a_table(collect_interval_ms=1000, last_collected_ts=watermark),
        since=datetime(2019, 12, 1, tzinfo=UTC),
        until=datetime(2026, 3, 8, tzinfo=UTC),
        now=datetime(2026, 3, 9, tzinfo=UTC),
        limits=limits(max_buckets=4),
    )
    assert plan.total_buckets == 4
    assert plan.last == watermark - timedelta(seconds=2)
    assert plan.first == plan.last - timedelta(seconds=3)
    assert any("向前采集器" in note for note in plan.notes)


def test_large_calendar_batches_are_lazy_and_keep_exact_counts() -> None:
    """验证大跨度批次切片按需迭代且总计数准确。"""
    now = datetime(2026, 10, 7, tzinfo=UTC)
    plan = plan_backfill(
        a_table(collect_mode="manual", collect_interval_ms=86_400_000),
        since=datetime.min.replace(tzinfo=UTC),
        until=now,
        now=now,
        limits=limits(timezone="America/New_York"),
    )
    batches = slice_batches(plan)
    assert iter(batches) is batches
    first = next(batches)
    assert first.count == BATCH_BUCKETS
    remaining = tuple(batches)
    assert len(remaining) + 1 == 834
    assert first.count + sum(batch.count for batch in remaining) == 200_000
    assert first.first == plan.first
    assert remaining[-1].last == plan.last


def test_a_watermark_left_off_grid_by_an_interval_change_still_plans() -> None:
    """验证周期变更后不在网格上的旧水位仍可正常计算避让边界。"""
    off_grid = CLOSED - 2 * HOUR + timedelta(minutes=15)

    guard = guard_bucket(
        grid(), a_table(last_collected_ts=off_grid), now=NOW, tail=2
    )

    assert guard == CLOSED - 4 * HOUR

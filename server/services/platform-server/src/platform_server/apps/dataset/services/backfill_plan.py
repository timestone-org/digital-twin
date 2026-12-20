"""计算历史回填的目标桶范围、裁剪约束与批次切分计划。"""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from itertools import islice

from lib.utils.timeutils import format_rfc3339, to_utc
from platform_server.apps.dataset.errors import DatasetBackfillInvalid
from platform_server.apps.dataset.models import DatasetTable
from platform_server.apps.dataset.services.aggregate import BucketWindow
from platform_server.apps.dataset.services.bucket_grid import (
    BucketGrid,
    BucketSelection,
)
from platform_server.apps.dataset.services.buckets import bucket_interval
from platform_server.apps.dataset.services.record_compute import (
    MAX_RECOMPUTE_ROWS,
)

BATCH_BUCKETS = 240  # 单批回填桶数
MAX_BACKFILL_BUCKETS = MAX_RECOMPUTE_ROWS  # 单次回填桶数上限
RAW_PATH = "raw"  # 原始表取数路径标识
_GUARD_GAP = 1  # 与向前采集右界的避让格数


@dataclass(frozen=True)
class PlanLimits:
    """定义回填计划的时区与区间裁剪上限。"""

    timezone: str
    # 点位历史保留天数上限
    retention_days: int | None
    # 向前采集尾部重算桶数
    recompute_tail_buckets: int
    max_buckets: int = MAX_BACKFILL_BUCKETS


@dataclass(frozen=True)
class BackfillBatch:
    """表示单个待回填批次的桶范围与数量。"""

    first: datetime
    last: datetime
    count: int
    selection: BucketSelection | None = None


@dataclass(frozen=True)
class BackfillPlan:
    """表示回填任务的最终桶范围、总数与裁剪说明。"""

    first: datetime
    last: datetime
    interval: timedelta
    timezone: str
    total_buckets: int
    is_clamped: bool
    notes: tuple[str, ...]
    selection: BucketSelection | None = None


def grid_of(table: DatasetTable, timezone: str) -> BucketGrid:
    """构建指定台账与时区对应的桶网格。

    Args: table, timezone。
    """
    return BucketGrid(
        interval=bucket_interval(table.collect_interval_ms), timezone=timezone
    )


def plan_backfill(
    table: DatasetTable,
    *,
    since: datetime,
    until: datetime,
    now: datetime,
    limits: PlanLimits,
) -> BackfillPlan:
    """生成经过区间对齐与约束裁剪的回填计划。

    Args: table, since, until, now, limits。
    """
    try:
        return _plan_request(
            table, since=since, until=until, now=now, limits=limits
        )
    except (ValueError, OverflowError) as exc:
        raise DatasetBackfillInvalid("所选时间超出可计算的桶范围") from exc


def _plan_request(
    table: DatasetTable,
    *,
    since: datetime,
    until: datetime,
    now: datetime,
    limits: PlanLimits,
) -> BackfillPlan:
    """执行回填请求的时间对齐、裁剪与计划组装。

    Args: table, since, until, now, limits。
    """
    since, until, now = to_utc(since), to_utc(until), to_utc(now)
    if until < since:
        raise DatasetBackfillInvalid("结束时间不能早于开始时间")
    grid = grid_of(table, limits.timezone)
    notes: list[str] = []
    guard = guard_bucket(
        grid, table, now=now, tail=limits.recompute_tail_buckets
    )
    selected, is_truncated = _request_selection(
        grid, (since, until, now), limits, notes, guard
    )
    selected = _retained_selection(grid, selected, now, limits, notes)
    if selected.count and selected.last > guard:
        if _guard_note(guard) not in notes:
            notes.append(_guard_note(guard))
        selected = selected.between(selected.first, guard)
    if not selected.count:
        raise DatasetBackfillInvalid(
            "所选区间里没有可回填的桶——整段要么早于点位历史的保留期，"
            "要么落在向前采集器仍会重写的那一截上"
        )
    if selected.count > limits.max_buckets or is_truncated:
        selected = selected.tail(limits.max_buckets)
        notes.append(_count_note(selected.first, limits.max_buckets))
    return _plan_of(grid, selected, notes)


def _request_selection(
    grid: BucketGrid,
    times: tuple[datetime, datetime, datetime],
    limits: PlanLimits,
    notes: list[str],
    guard: datetime,
) -> tuple[BucketSelection, bool]:
    """根据请求范围与限制条件生成候选桶集合。

    Args: grid, times, limits, notes, guard。
    """
    since, until, now = times
    if limits.retention_days is not None:
        cutoff = now - timedelta(days=limits.retention_days)
        if since < cutoff:
            since = cutoff
            notes.append(_floor_note(cutoff, limits.retention_days))
    margin = min(timedelta(days=2), datetime.max.replace(tzinfo=UTC) - guard)
    if until > guard + margin:
        notes.append(_guard_note(guard))
    until = min(until, now, guard + margin)
    span = grid.interval * (limits.max_buckets + 2) + timedelta(days=4)
    distance = until - datetime.min.replace(tzinfo=UTC)
    bounded = until - min(span, distance)
    is_truncated = since < bounded
    since = max(since, bounded)
    try:
        return grid.identities_for_span(since, until), is_truncated
    except (ValueError, OverflowError) as exc:
        raise DatasetBackfillInvalid("所选时间超出可计算的桶范围") from exc


def _retained_selection(
    grid: BucketGrid,
    selected: BucketSelection,
    now: datetime,
    limits: PlanLimits,
    notes: list[str],
) -> BucketSelection:
    """过滤出完整落在保留期内的桶集合。

    Args: grid, selected, now, limits, notes。
    """
    if limits.retention_days is None:
        return selected
    cutoff = now - timedelta(days=limits.retention_days)
    retained = grid.retained(selected, cutoff)
    if retained.count != selected.count and not any(
        "保留期" in note for note in notes
    ):
        floor = retention_floor(
            grid, now=now, retention_days=limits.retention_days
        )
        notes.append(_floor_note(floor or cutoff, limits.retention_days))
    return retained


def _plan_of(
    grid: BucketGrid,
    selected: BucketSelection,
    notes: list[str],
) -> BackfillPlan:
    """组装最终回填计划对象并附加取数路径说明。

    Args: grid, selected, notes。
    """
    is_clamped = bool(notes)
    notes.append(
        "取数走点位历史原始表：本仓没有 1 小时连续聚合视图，"
        "区间越长越慢，建议分段回填"
    )
    return BackfillPlan(
        first=selected.first,
        last=selected.last,
        interval=grid.interval,
        timezone=grid.timezone,
        total_buckets=selected.count,
        is_clamped=is_clamped,
        notes=tuple(notes),
        selection=selected,
    )


def retention_floor(
    grid: BucketGrid, *, now: datetime, retention_days: int | None
) -> datetime | None:
    """计算保留期允许回填的最早完整桶起点。

    Args: grid, now, retention_days。
    """
    if retention_days is None:
        return None
    cutoff = now - timedelta(days=retention_days)
    selected = grid.identities_for_span(cutoff, cutoff + timedelta(days=2))
    return grid.retained(selected, cutoff).first


def guard_bucket(
    grid: BucketGrid, table: DatasetTable, *, now: datetime, tail: int
) -> datetime:
    """计算回填允许写入的最大桶右界。

    Args: grid, table, now, tail。
    """
    last_closed = grid.last_closed(now)
    if table.collect_mode != "aggregate" or not table.is_enabled:
        return last_closed
    reach = min(last_closed, _collector_first(grid, table, now=now, tail=tail))
    return grid.shift(reach, -_GUARD_GAP)


def slice_batches(plan: BackfillPlan) -> Iterator[BackfillBatch]:
    """按固定批次大小切分回填计划的桶序列。

    Args: plan。
    """
    grid = BucketGrid(interval=plan.interval, timezone=plan.timezone)
    selected = plan.selection or grid.selection(plan.first, plan.last)
    pending = selected.iterate()
    while starts := tuple(islice(pending, BATCH_BUCKETS)):
        chunk = selected.between(starts[0], starts[-1])
        yield BackfillBatch(
            first=chunk.first,
            last=chunk.last,
            count=len(starts),
            selection=chunk,
        )


def batch_window(plan: BackfillPlan, batch: BackfillBatch) -> BucketWindow:
    """将单个回填批次转换为聚合查询窗口。

    Args: plan, batch。
    """
    grid = BucketGrid(interval=plan.interval, timezone=plan.timezone)
    return BucketWindow(
        starts=(
            batch.selection or grid.selection(batch.first, batch.last)
        ).sequence(),
        interval=plan.interval,
        timezone=plan.timezone,
    )


def _collector_first(
    grid: BucketGrid, table: DatasetTable, *, now: datetime, tail: int
) -> datetime:
    """计算向前采集器下一轮的起始桶。

    Args: grid, table, now, tail。
    """
    watermark = table.last_collected_ts
    if watermark is None:
        return grid.last_closed(now)
    return grid.shift(grid.resume(watermark), 1 - tail)


def _floor_note(floor: datetime, retention_days: int | None) -> str:
    """生成起点受保留期约束的中文说明。

    Args: floor, retention_days。
    """
    return (
        f"起点早于点位历史的保留期（{retention_days} 天），已上移到 "
        f"{format_rfc3339(floor)}：更早的原始样本已被清理，重算只会得到空行。"
        "⚠ 边界那个桶是**向上**取整的——半桶样本折算出来是个错的数"
    )


def _guard_note(guard: datetime) -> str:
    """生成终点受向前采集范围约束的中文说明。

    Args: guard。
    """
    return (
        f"终点已下移到 {format_rfc3339(guard)}：再往后的桶仍归向前采集器写，"
        "两边同时写同一行只会互相覆盖。那一段不必回填——采集器会自己算到"
    )


def _count_note(first: datetime, max_buckets: int) -> str:
    """生成桶数达到上限裁剪时的中文说明。

    Args: first, max_buckets。
    """
    return (
        f"单次回填最多 {max_buckets} 个桶，起点已下移到 "
        f"{format_rfc3339(first)}：留下的是**较新**的那一段，"
        "更早的区间请再发一次回填"
    )

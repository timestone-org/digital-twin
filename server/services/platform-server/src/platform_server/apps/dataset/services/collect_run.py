"""执行单张台账在一轮周期采集中的分桶聚合、写入、重算与水位推进。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from platform_server.apps.dataset.crud import (
    CollectedRow,
    RecordWindow,
    column_crud,
    record_crud,
    table_crud,
)
from platform_server.apps.dataset.errors import DatasetRecordInvalid
from platform_server.apps.dataset.models import DatasetColumn, DatasetTable
from platform_server.apps.dataset.services.aggregate import (
    BucketWindow,
    Cell,
    HistoryReader,
    PointColumn,
    aggregate_cells,
)
from platform_server.apps.dataset.services.buckets import (
    bucket_interval,
    bucket_sequence,
    collected_row_id,
    last_closed_bucket,
    resume_bucket,
    shift_bucket,
)
from platform_server.apps.dataset.services.dirty import (
    DatasetDirtyLog,
    mark_dirty,
)
from platform_server.apps.dataset.services.presenters import to_column_out
from platform_server.apps.dataset.services.record_compute import (
    build_scope,
    recompute_range,
)
from platform_server.apps.dataset.services.record_history import (
    ComputeScope,
    prepare_models,
)
from platform_server.apps.dataset.services.record_values import coerce
from platform_server.apps.dataset.services.sessions import Sessions
from timeseries import InvalidNodeKey, split_node_key

_logger = get_logger("platform.dataset.collect")

POINT_SOURCE = "point"  # 点位汇总列来源标识
MANUAL_SOURCE = "manual"  # 人工录入列来源标识
FORMULA_SOURCE = "formula"  # 公式计算列来源标识


@dataclass(frozen=True)
class RunContext:
    """封装单次采集所需的外部协作者与桶时区配置。"""

    history: HistoryReader
    dirty: DatasetDirtyLog
    timezone: str


@dataclass(frozen=True)
class RunLimits:
    """定义单表每轮采集的窗口限制参数。"""

    # 每轮额外重算的最近已关闭桶数
    recompute_tail_buckets: int
    # 每轮最多处理的桶数量上限
    max_buckets_per_tick: int


@dataclass(frozen=True)
class RunOutcome:
    """表示单表本轮采集的执行结果摘要。"""

    table_code: str
    buckets: int
    written: int
    watermark: datetime | None
    # 是否因缺少点位汇总列而未推进水位
    is_awaiting_columns: bool


@dataclass(frozen=True)
class _Plan:
    """表示单表本轮采集的配置快照、目标窗口与公式上下文。"""

    table: DatasetTable
    columns: list[DatasetColumn]
    points: list[PointColumn]
    window: BucketWindow
    formulas: ComputeScope | None


async def collect_table(
    sessions: Sessions,
    context: RunContext,
    *,
    table_id: uuid.UUID,
    now: datetime,
    limits: RunLimits,
) -> RunOutcome | None:
    """采集指定台账已关闭的时间桶并更新水位。

    Args: sessions, context, table_id, now, limits。
    """
    async with sessions.session() as read:
        plan = await _plan(read, table_id, context.timezone, now, limits)
    if not isinstance(plan, _Plan):
        return plan
    cells = await aggregate_cells(
        context.history, columns=plan.points, window=plan.window
    )
    rows = collected_rows(table_id, cells, manual_defaults(plan.columns))
    formulas = plan.formulas
    if rows and formulas is not None:
        formulas = await prepare_models(sessions, formulas)
    async with sessions.session() as write:
        return await _save(write, context, plan, rows, formulas)


async def _plan(
    session: AsyncSession,
    table_id: uuid.UUID,
    timezone: str,
    now: datetime,
    limits: RunLimits,
) -> _Plan | RunOutcome | None:
    """加载台账配置并生成本轮采集计划。

    Args: session, table_id, timezone, now, limits。
    """
    table = await table_crud.get(session, table_id)
    if table is None:
        return None
    columns = await column_crud.list_by_table(session, table_id)
    points = point_columns(table, columns)
    if not points:
        return _awaiting(table)
    window = _window_of(table, now=now, timezone=timezone, limits=limits)
    if window is None:
        return _awaiting(table, is_awaiting_columns=False)
    formulas = None
    if any(column.source == FORMULA_SOURCE for column in columns):
        formulas = await build_scope(
            session, columns=columns, timezone=ZoneInfo(timezone)
        )
    return _Plan(table, columns, points, window, formulas)


async def _save(
    session: AsyncSession,
    context: RunContext,
    plan: _Plan,
    rows: list[CollectedRow],
    formulas: ComputeScope | None,
) -> RunOutcome | None:
    """写入本轮聚合行、触发公式重算并推进水位。

    Args: session, context, plan, rows, formulas。
    """
    table = await table_crud.lock_for_collection(session, plan.table.id)
    if table is None:
        return None
    columns = await column_crud.list_by_table(session, table.id)
    if _schedule(table) != _schedule(plan.table) or not _same_columns(
        columns, plan.columns
    ):
        return _awaiting(table, is_awaiting_columns=False)
    if rows:
        await record_crud.upsert_collected(
            session,
            table_id=table.id,
            rows=rows,
            manual_keys=manual_keys(columns),
        )
        if formulas is not None and not formulas.plan.is_empty:
            await _recompute(session, table, plan.window, formulas)
        mark_dirty(session, context.dirty, table.code)
    table.last_collected_ts = plan.window.starts[-1]
    return RunOutcome(
        table.code,
        len(plan.window.starts),
        len(rows),
        table.last_collected_ts,
        False,
    )


def _schedule(table: DatasetTable) -> tuple[str, bool, int, datetime | None]:
    """提取台账用于并发变化检测的调度参数快照。

    Args: table。
    """
    return (
        table.collect_mode,
        table.is_enabled,
        table.collect_interval_ms,
        table.last_collected_ts,
    )


def _same_columns(
    current: Sequence[DatasetColumn], planned: Sequence[DatasetColumn]
) -> bool:
    """比较当前列定义与计划快照是否一致。

    Args: current, planned。
    """
    return [to_column_out(column) for column in current] == [
        to_column_out(column) for column in planned
    ]


async def _recompute(
    session: AsyncSession,
    table: DatasetTable,
    window: BucketWindow,
    formulas: ComputeScope,
) -> None:
    """重算本轮受影响记录的公式列并在超限时跳过。

    Args: session, table, window, formulas。
    """
    target = (
        RecordWindow(table_id=table.id)
        if formulas.plan.needs_whole
        else RecordWindow(
            table_id=table.id,
            since=window.starts[0],
            until=window.starts[-1],
        )
    )
    try:
        await recompute_range(
            session,
            formulas,
            table_id=table.id,
            window=target,
        )
    except DatasetRecordInvalid as error:
        _logger.warning(
            "dataset_collect_recompute_skipped",
            "公式列本拍未重算，原始采集照常写入",
            table_code=table.code,
            error_type=type(error).__name__,
        )


def point_columns(
    table: DatasetTable, columns: Sequence[DatasetColumn]
) -> list[PointColumn]:
    """筛选并解析可参与聚合的点位汇总列。

    Args: table, columns。
    """
    found: list[PointColumn] = []
    for column in columns:
        if column.source != POINT_SOURCE or not column.node_key:
            continue
        parsed = _parse_node_key(table, column)
        if parsed is not None:
            found.append(parsed)
    return found


def _parse_node_key(
    table: DatasetTable, column: DatasetColumn
) -> PointColumn | None:
    """解析列绑定的点位节点键并构造点位列定义。

    Args: table, column。
    """
    node_key = column.node_key or ""
    try:
        source_id, point_code = split_node_key(node_key)
    except InvalidNodeKey:
        _logger.warning(
            "dataset_collect_node_key_unusable",
            "这一列绑的点位身份不合法，本拍跳过它",
            table_code=table.code,
            column_key=column.key,
        )
        return None
    return PointColumn(
        key=column.key,
        node_key=node_key,
        agg=column.agg,
        source_id=source_id,
        point_code=point_code,
    )


def manual_keys(columns: Sequence[DatasetColumn]) -> list[str]:
    """提取采集写入时需保留原值的非点位列键列表。

    Args: columns。
    """
    return [column.key for column in columns if column.source != POINT_SOURCE]


def manual_defaults(columns: Sequence[DatasetColumn]) -> dict[str, Any]:
    """提取并转换人工录入列的默认值映射。

    Args: columns。
    """
    defaults: dict[str, Any] = {}
    for column in columns:
        if column.source != MANUAL_SOURCE or column.default_value is None:
            continue
        try:
            coerced = coerce(column.default_value, column)
        except DatasetRecordInvalid:
            _logger.warning(
                "dataset_collect_default_unusable",
                "人工录入列的默认值与类型不符，本拍跳过它",
                column_key=column.key,
                data_type=column.data_type,
            )
            continue
        if coerced is not None:
            defaults[column.key] = coerced
    return defaults


def collected_rows(
    table_id: uuid.UUID,
    cells: dict[datetime, dict[str, Cell]],
    defaults: dict[str, Any],
) -> list[CollectedRow]:
    """将聚合单元按桶转换为待写入的非空台账记录列表。

    Args: table_id, cells, defaults。
    """
    rows: list[CollectedRow] = []
    for bucket in sorted(cells):
        found = cells[bucket]
        if all(cell.value is None for cell in found.values()):
            continue
        rows.append(
            CollectedRow(
                ts=bucket,
                row_id=collected_row_id(table_id, bucket),
                values={
                    **defaults,
                    **{key: cell.value for key, cell in found.items()},
                },
                samples={key: cell.samples for key, cell in found.items()},
            )
        )
    return rows


def _window_of(
    table: DatasetTable,
    *,
    now: datetime,
    timezone: str,
    limits: RunLimits,
) -> BucketWindow | None:
    """计算本轮需要采集的已关闭时间桶窗口。

    Args: table, now, timezone, limits。
    """
    interval = bucket_interval(table.collect_interval_ms)
    last_closed = last_closed_bucket(now, interval=interval, timezone=timezone)
    first = _first_bucket(
        table, last_closed, interval=interval, timezone=timezone, limits=limits
    )
    if first > last_closed:
        return None
    span = max(limits.max_buckets_per_tick, limits.recompute_tail_buckets + 1)
    reachable = shift_bucket(
        first,
        steps=span - 1,
        interval=interval,
        timezone=timezone,
    )
    starts = bucket_sequence(
        first,
        min(last_closed, reachable),
        interval=interval,
        timezone=timezone,
    )
    return BucketWindow(starts=starts, interval=interval, timezone=timezone)


def _first_bucket(
    table: DatasetTable,
    last_closed: datetime,
    *,
    interval: timedelta,
    timezone: str,
    limits: RunLimits,
) -> datetime:
    """计算本轮采集的起始时间桶身份。

    Args: table, last_closed, interval, timezone, limits。
    """
    watermark = table.last_collected_ts
    if watermark is None:
        return last_closed
    return shift_bucket(
        resume_bucket(watermark, interval=interval, timezone=timezone),
        steps=1 - limits.recompute_tail_buckets,
        interval=interval,
        timezone=timezone,
    )


def _awaiting(
    table: DatasetTable, *, is_awaiting_columns: bool = True
) -> RunOutcome:
    """构造未执行写入且保留原水位的采集结果。

    Args: table, is_awaiting_columns。
    """
    return RunOutcome(
        table_code=table.code,
        buckets=0,
        written=0,
        watermark=table.last_collected_ts,
        is_awaiting_columns=is_awaiting_columns,
    )

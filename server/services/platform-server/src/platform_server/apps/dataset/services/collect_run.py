"""一张台账在一拍里的采集：定桶 → 折算 → 幂等写 → 重算 → 推水位 → 报脏。

调度那一层在 `services/collector.py`；这里只管**一张表、一个事务**里发生的事，
故一张表出问题不会带走同一拍里其余的表（§12）。
"""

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

# 三档列来源，取值集合见 `protocols.ColumnSource`
POINT_SOURCE = "point"
MANUAL_SOURCE = "manual"
FORMULA_SOURCE = "formula"


@dataclass(frozen=True)
class RunContext:
    """一次采集要用的协作者与口径。

    ⚠ `timezone` 同时喂给 SQL 的 `time_bucket` 与 Python 的 `bucket_start`，
    只能是 `PLATFORM_DATASET_BUCKET_TIMEZONE` 那一个（§4.5.1）。
    """

    history: HistoryReader
    dirty: DatasetDirtyLog
    timezone: str


@dataclass(frozen=True)
class RunLimits:
    """一拍里单表的两个上限。"""

    #: 每拍额外重算最近这么多个**已关闭**的桶，兜住迟到数据（D6）
    recompute_tail_buckets: int
    #: 一拍最多算多少个桶。停机很久之后靠一拍一段往前追，而不是一次扫回全部
    max_buckets_per_tick: int


@dataclass(frozen=True)
class RunOutcome:
    """一张表这一拍的结论。"""

    table_code: str
    buckets: int
    written: int
    watermark: datetime | None
    #: 一根点位列都没绑，这一拍连水位都不推
    is_awaiting_columns: bool


@dataclass(frozen=True)
class _Plan:
    """单表本拍的配置快照、桶范围与公式。"""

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
    """采集已关闭的桶。

    Args: sessions, context, table_id, now, limits。"""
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
    return (
        table.collect_mode,
        table.is_enabled,
        table.collect_interval_ms,
        table.last_collected_ts,
    )


def _same_columns(
    current: Sequence[DatasetColumn], planned: Sequence[DatasetColumn]
) -> bool:
    return [to_column_out(column) for column in current] == [
        to_column_out(column) for column in planned
    ]


async def _recompute(
    session: AsyncSession,
    table: DatasetTable,
    window: BucketWindow,
    formulas: ComputeScope,
) -> None:
    """重算本拍公式，历史超限时保存原始桶。

    Args: session, table, window, formulas。"""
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
    """能真正参与聚合的点位列。绑定串写坏的那几列跳过并记一条。

    ⚠ 跳过而不是抛：它跑在 leader 的后台 loop 里，一列配坏不该让整张表的采集
    从此停住（§4.4）。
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
    """把列上的 `node_key` 拆成点位身份；拆不开给 None。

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
    """更新时要从 EXCLUDED 里减掉的那些键 —— 一切非点位汇总列。

    ⚠ 不减掉就是每一拍拿默认值盖掉人填的数（`record_crud.upsert_collected`）。
    ⚠ 与回填共用这一份：两处各写一份「哪些键归人管」，漂了不会报错，只会在
    某一条路径上把人工录入值悄悄抹平。
    Args: columns。
    """
    return [column.key for column in columns if column.source != POINT_SOURCE]


def manual_defaults(columns: Sequence[DatasetColumn]) -> dict[str, Any]:
    """人工录入列的表单默认值，按列类型归一。

    ⚠ 只给**新建**的行用：更新时这些键会从 EXCLUDED 里被减掉，否则每一拍都拿
    默认值盖掉人填的数（`record_crud.upsert_collected`）。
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
    """把折算结果摊成待写的行，按桶升序。

    ⚠ 整行全空的桶**不写行**（D3）：一格都算不出来的桶写出去就是一行永远解释
    不清的空记录，而它在图上与一个真实的零点长得一模一样。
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
    """这一拍该算哪几个桶；一个都轮不到给 None。

    ⚠ 只算**已经关闭**的桶：当前这个桶还在收数，此刻折算出来的是半截的数，
    而它会被下一拍原地改掉——图上表现为最后一格反复跳。
    Args: table, now, timezone, limits。
    """
    interval = bucket_interval(table.collect_interval_ms)
    last_closed = last_closed_bucket(now, interval=interval, timezone=timezone)
    first = _first_bucket(
        table, last_closed, interval=interval, timezone=timezone, limits=limits
    )
    if first > last_closed:
        return None
    # ⚠ 先把右界压到上限之内再展开：停机一个月的 1 秒表展开出来是几百万个桶，
    # 而那一串在算出上限之前就已经把内存吃掉了
    # ⚠ 上限至少要比尾部重算多一格，否则每拍只重写旧桶，水位停住甚至倒退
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
    """这一拍从哪个桶开始算。

    ⚠ 从没算过的表**只算最近一个已关闭的桶**，不倒着补历史：补历史是回填
    （第 6 期）那件显式触发的事，让它在建表之后自己跑起来等于随手扫全表。
    Args: table, last_closed, interval, timezone, limits。
    """
    watermark = table.last_collected_ts
    if watermark is None:
        return last_closed
    # ⚠ 改过周期的表水位不在新网格上，直接移格会抛异常，这张表从此再也不采
    return shift_bucket(
        resume_bucket(watermark, interval=interval, timezone=timezone),
        steps=1 - limits.recompute_tail_buckets,
        interval=interval,
        timezone=timezone,
    )


def _awaiting(
    table: DatasetTable, *, is_awaiting_columns: bool = True
) -> RunOutcome:
    """一拍什么都没算时的结论，水位原地不动。

    Args: table, is_awaiting_columns。
    """
    return RunOutcome(
        table_code=table.code,
        buckets=0,
        written=0,
        watermark=table.last_collected_ts,
        is_awaiting_columns=is_awaiting_columns,
    )

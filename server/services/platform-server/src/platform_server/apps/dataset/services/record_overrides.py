"""提供台账点位汇总列人工修正的写入、撤销与批量清除服务。"""

import asyncio
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from platform_server.apps.dataset.crud import (
    RecordWindow,
    record_crud,
)
from platform_server.apps.dataset.models import DatasetColumn, DatasetRecord
from platform_server.apps.dataset.schemas import (
    OverrideBulkClearIn,
    OverrideBulkClearOut,
    OverrideClearIn,
    OverrideWriteIn,
    OverrideWriteOut,
)
from platform_server.apps.dataset.services.dirty import mark_dirty
from platform_server.apps.dataset.services.record_compute import (
    MAX_RECOMPUTE_ROWS,
    YIELD_EVERY,
    RecomputeOutcome,
    recompute_range,
)
from platform_server.apps.dataset.services.record_history import ComputeScope
from platform_server.apps.dataset.services.record_values import (
    Actor,
    coerce,
    make_override,
    rejected,
)
from platform_server.apps.dataset.services.record_write import (
    RecordLocator,
    RecordWriter,
    recompute_row,
    require_record,
    write_out,
)

_logger = get_logger("platform.dataset.override")


async def write_overrides(
    session: AsyncSession,
    writer: RecordWriter,
    *,
    locator: RecordLocator,
    payload: OverrideWriteIn,
) -> OverrideWriteOut:
    """写入或撤销指定数据行的人工修正值并触发公式重算。

    Args: session, writer, locator, payload。
    """
    table, columns, scope = await writer.prepare(
        locator.table_id, session=session
    )
    record = await require_record(session, locator)
    before = set(record.overrides_json or {})
    entries, dropped = _entries_of(
        payload.values, columns, actor=writer.actor, reason=payload.reason
    )
    record.overrides_json = _merged(record, entries, dropped) or None
    await recompute_row(session, scope, record)
    await record_crud.save_one(session, record)
    mark_dirty(session, writer.dirty, table.code)
    cleared = sorted(before - set(record.overrides_json or {}))
    _log_write(table.id, record, written=sorted(entries), cleared=cleared)
    return await _override_out(session, scope, record, cleared)


async def clear_overrides(
    session: AsyncSession,
    writer: RecordWriter,
    *,
    locator: RecordLocator,
    payload: OverrideClearIn | None,
) -> OverrideWriteOut:
    """撤销指定数据行的人工修正，未指定列名时清空整行修正。

    Args: session, writer, locator, payload。
    """
    table, _columns, scope = await writer.prepare(
        locator.table_id, session=session
    )
    record = await require_record(session, locator)
    existing = dict(record.overrides_json or {})
    keys = None if payload is None else payload.keys
    remaining = (
        {}
        if keys is None
        else {
            key: entry
            for key, entry in existing.items()
            if key not in set(keys)
        }
    )
    cleared = sorted(set(existing) - set(remaining))
    if cleared:
        record.overrides_json = remaining or None
        await recompute_row(session, scope, record)
        await record_crud.save_one(session, record)
        mark_dirty(session, writer.dirty, table.code)
    return await _override_out(session, scope, record, cleared)


async def clear_overrides_in_range(
    session: AsyncSession,
    writer: RecordWriter,
    *,
    table_id: uuid.UUID,
    payload: OverrideBulkClearIn,
) -> OverrideBulkClearOut:
    """按列与时间范围批量撤销人工修正并重算受影响的公式列。

    Args: session, writer, table_id, payload。
    """
    table, columns, scope = await writer.prepare(table_id, session=session)
    _require_known(payload.column_keys, columns)
    swept = await _sweep(session, table.id, payload)
    if not swept.rows:
        return _bulk_out(swept, RecomputeOutcome(0, 0, False, 0))
    await record_crud.save_many(session, swept.modified)
    mark_dirty(session, writer.dirty, table.code)
    outcome = await recompute_range(
        session,
        scope,
        table_id=table.id,
        window=RecordWindow(
            table_id=table.id,
            since=None if scope.plan.needs_whole else swept.earliest,
        ),
    )
    _log_bulk(table.id, swept, outcome)
    return _bulk_out(swept, outcome)


@dataclass
class _Swept:
    """批量撤销人工修正的统计结果。"""

    rows: int = 0
    cells: int = 0
    is_truncated: bool = False
    earliest: datetime | None = None
    modified: list[DatasetRecord] = field(default_factory=list[DatasetRecord])


async def _sweep(
    session: AsyncSession, table_id: uuid.UUID, payload: OverrideBulkClearIn
) -> _Swept:
    """扫描时间范围内指定列的人工修正并执行清除。

    Args: session, table_id, payload。
    """
    fetched = await record_crud.scan_oldest(
        session,
        window=RecordWindow(
            table_id=table_id,
            since=payload.since,
            until=payload.until,
            has_overrides=True,
        ),
        limit=MAX_RECOMPUTE_ROWS,
    )
    swept = _Swept()
    swept.is_truncated = len(fetched) > MAX_RECOMPUTE_ROWS
    wanted = set(payload.column_keys)
    for position, record in enumerate(fetched[:MAX_RECOMPUTE_ROWS]):
        _strip(record, wanted, swept)
        if (position + 1) % YIELD_EVERY == 0:
            await asyncio.sleep(0)
    return swept


def _strip(record: DatasetRecord, wanted: set[str], swept: _Swept) -> None:
    """清除单条记录中指定列的人工修正并更新统计。

    Args: record, wanted, swept。
    """
    existing = dict(record.overrides_json or {})
    hit = wanted & set(existing)
    if not hit:
        return
    for key in hit:
        del existing[key]
    record.overrides_json = existing or None
    swept.rows += 1
    swept.cells += len(hit)
    swept.modified.append(record)
    if swept.earliest is None:
        swept.earliest = record.ts


def _entries_of(
    raw: dict[str, Any],
    columns: Sequence[DatasetColumn],
    *,
    actor: Actor,
    reason: str | None,
) -> tuple[dict[str, Any], set[str]]:
    """校验并将输入值转换为待写入的修正条目与待撤销列名集合。

    Args: raw, columns, actor, reason。
    """
    by_key = {column.key: column for column in columns}
    moment = utcnow()
    entries: dict[str, Any] = {}
    dropped: set[str] = set()
    for key, value in raw.items():
        column = _writable(key, by_key.get(key))
        coerced = coerce(value, column)
        if coerced is None:
            dropped.add(key)
            continue
        entries[key] = make_override(
            coerced, actor=actor, reason=reason, at=moment
        )
    return entries, dropped


def _writable(key: str, column: DatasetColumn | None) -> DatasetColumn:
    """校验指定列是否允许写入人工修正。

    Args: key, column。
    """
    if column is None:
        raise rejected(key, f"列「{key}」不存在")
    if column.source != "point":
        raise rejected(
            key,
            f"列「{column.name}」不是点位汇总列，不能写人工修正："
            "人工录入列请直接编辑原始值，公式列请改公式",
        )
    return column


def _merged(
    record: DatasetRecord, entries: dict[str, Any], dropped: set[str]
) -> dict[str, Any]:
    """合并记录已有修正与本次写入及撤销结果。

    Args: record, entries, dropped。
    """
    merged = {
        key: entry
        for key, entry in (record.overrides_json or {}).items()
        if key not in dropped
    }
    merged.update(entries)
    return merged


def _require_known(
    keys: Sequence[str], columns: Sequence[DatasetColumn]
) -> None:
    """校验目标列名均存在于台账列定义中。

    Args: keys, columns。
    """
    known = {column.key for column in columns}
    unknown = sorted(set(keys) - known)
    if unknown:
        raise rejected(unknown[0], f"列不存在：{'、'.join(unknown)}")


async def _override_out(
    session: AsyncSession,
    scope: ComputeScope,
    record: DatasetRecord,
    cleared: list[str],
) -> OverrideWriteOut:
    """构造单行人工修正操作的响应对象。

    Args: session, scope, record, cleared。
    """
    written = await write_out(session, scope, record)
    return OverrideWriteOut(
        record=written.record,
        has_stale_downstream=written.has_stale_downstream,
        cleared=cleared,
    )


def _bulk_out(swept: _Swept, outcome: RecomputeOutcome) -> OverrideBulkClearOut:
    """构造批量撤销人工修正的响应对象。

    Args: swept, outcome。
    """
    return OverrideBulkClearOut(
        cleared_rows=swept.rows,
        cleared_cells=swept.cells,
        recomputed=outcome.recomputed,
        failed=outcome.failed,
        is_truncated=swept.is_truncated or outcome.is_truncated,
        limit=MAX_RECOMPUTE_ROWS,
    )


def _log_write(
    table_id: uuid.UUID,
    record: DatasetRecord,
    *,
    written: list[str],
    cleared: list[str],
) -> None:
    """记录单行人工修正写入日志。

    Args: table_id, record, written, cleared。
    """
    _logger.info(
        "dataset_overrides_written",
        "台账人工修正已写入",
        table_id=str(table_id),
        row_id=str(record.row_id),
        written=len(written),
        cleared=len(cleared),
    )


def _log_bulk(
    table_id: uuid.UUID, swept: _Swept, outcome: RecomputeOutcome
) -> None:
    """记录批量撤销人工修正日志。

    Args: table_id, swept, outcome。
    """
    _logger.info(
        "dataset_overrides_cleared",
        "台账人工修正已批量撤销",
        table_id=str(table_id),
        cleared_rows=swept.rows,
        cleared_cells=swept.cells,
        recomputed=outcome.recomputed,
    )

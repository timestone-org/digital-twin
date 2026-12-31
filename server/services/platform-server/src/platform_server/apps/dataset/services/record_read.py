"""提供台账记录分页查询、最新值读取与时间序列查询服务。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors.base import FieldError, ValidationFailed
from lib.utils.timeutils import to_utc
from lib.web import CursorPage, CursorParams, decode_cursor, encode_cursor
from platform_server.apps.dataset.crud import (
    RecordWindow,
    column_crud,
    record_crud,
    table_crud,
)
from platform_server.apps.dataset.models import DatasetRecord, DatasetTable
from platform_server.apps.dataset.protocols import as_collect_mode
from platform_server.apps.dataset.schemas import (
    BatchLatestItemOut,
    BatchLatestOut,
    DatasetSeriesPointOut,
    LatestOut,
    RecordOut,
    SeriesOut,
)
from platform_server.apps.dataset.schemas.record import MAX_SERIES_ROWS
from platform_server.apps.dataset.services.effective import (
    effective_merged,
    effective_values,
    merge_effective,
)
from platform_server.apps.dataset.services.latest_cache import (
    CachedLatest,
    DatasetLatestCache,
)
from platform_server.apps.dataset.services.presenters import to_record_out
from platform_server.apps.dataset.services.table_service import require_table

_CURSOR_TS = "ts"  # 分页游标时间戳键
_CURSOR_ROW = "row_id"  # 分页游标行标识键


@dataclass(frozen=True)
class RecordFilters:
    """台账记录查询的时间范围过滤条件。"""

    since: datetime | None = None
    until: datetime | None = None


@dataclass(frozen=True)
class WindowScan:
    """时间窗口记录扫描结果及截断状态。"""

    rows: list[DatasetRecord]
    is_truncated: bool
    limit: int


def parse_filters(*, since: str | None, until: str | None) -> RecordFilters:
    """解析起止时间查询参数并构造记录过滤条件。

    Args: since, until。
    """
    return RecordFilters(
        since=_parse_moment(since, "since"),
        until=_parse_moment(until, "until"),
    )


def _parse_moment(raw: str | None, field: str) -> datetime | None:
    """将时间字符串参数解析为 UTC 时间戳。

    Args: raw, field。
    """
    if raw is None:
        return None
    try:
        return to_utc(datetime.fromisoformat(raw))
    except ValueError as error:
        raise ValidationFailed(
            "时刻格式不合法",
            details=(
                FieldError(
                    field=field,
                    code="invalid_moment",
                    message="应为 RFC3339 时刻，例如 2026-08-23T10:00:00Z",
                ),
            ),
        ) from error


async def list_records(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    filters: RecordFilters,
    page: CursorParams,
) -> CursorPage[RecordOut]:
    """按时间倒序分页查询指定台账的数据记录。

    Args: session, table_id, filters, page。
    """
    table = await require_table(session, table_id)
    window = RecordWindow(
        table_id=table.id,
        since=filters.since,
        until=filters.until,
        after_key=_anchor_of(page.after),
    )
    scan = await scan_window(session, window=window, limit=page.limit)
    return CursorPage[RecordOut](
        items=[to_record_out(row) for row in scan.rows],
        next=_next_cursor(scan),
        has_more=scan.is_truncated,
    )


async def scan_window(
    session: AsyncSession, *, window: RecordWindow, limit: int
) -> WindowScan:
    """按时间窗口读取最新的一批记录并判断是否发生截断。

    Args: session, window, limit。
    """
    fetched = await record_crud.scan_newest(session, window=window, limit=limit)
    return WindowScan(
        rows=fetched[:limit], is_truncated=len(fetched) > limit, limit=limit
    )


@dataclass(frozen=True)
class EffectiveRow:
    """单条台账记录的生效值数据视图。"""

    ts: datetime
    source: str
    values: dict[str, object]


@dataclass(frozen=True)
class EffectiveScan:
    """时间窗口内按时间升序排列的生效值扫描结果。"""

    rows: tuple[EffectiveRow, ...]
    is_truncated: bool


@dataclass(frozen=True)
class EffectiveWindow:
    """批量读取生效值时的台账、时间与来源边界。"""

    table_id: uuid.UUID
    since: datetime | None = None
    until: datetime | None = None
    sources: tuple[str, ...] = ()


async def scan_effective(
    session: AsyncSession, *, window: EffectiveWindow, limit: int
) -> EffectiveScan:
    """按时间窗口读取台账记录的生效值及截断标识。

    Args: session, window, limit。
    """
    table = await require_table(session, window.table_id)
    scan = await scan_window(
        session,
        window=RecordWindow(
            table_id=table.id,
            since=window.since,
            until=window.until,
            sources=window.sources,
        ),
        limit=limit,
    )
    return EffectiveScan(
        rows=tuple(
            EffectiveRow(
                ts=row.ts, source=row.source, values=effective_merged(row)
            )
            for row in reversed(scan.rows)
        ),
        is_truncated=scan.is_truncated,
    )


async def read_latest(
    session: AsyncSession, *, table_id: uuid.UUID
) -> LatestOut:
    """读取指定台账最新一条记录的生效值与计算值。

    Args: session, table_id。
    """
    table = await require_table(session, table_id)
    record = await record_crud.latest(session, table.id)
    if record is None:
        return LatestOut(ts=None, values={}, computed={})
    return LatestOut(
        ts=record.ts,
        values=effective_values(record),
        computed=dict(record.computed_json or {}),
    )


@dataclass(frozen=True)
class LatestByCode:
    """按台账编码查询到的最新生效值与采集状态。"""

    ts: datetime | None
    values: dict[str, object]
    collect_mode: str
    collect_interval_ms: int
    is_enabled: bool
    column_keys: frozenset[str] = frozenset()
    table_id: uuid.UUID | None = None
    raw_values: dict[str, object] | None = None
    computed: dict[str, object] | None = None


def _latest_from_cached(cached: CachedLatest) -> LatestByCode:
    """将缓存快照转换为按台账编码查询的最新值视图。Args: cached。"""
    return LatestByCode(
        ts=cached.ts,
        values={**cached.raw_values, **cached.computed},
        collect_mode=cached.collect_mode,
        collect_interval_ms=cached.collect_interval_ms,
        is_enabled=cached.is_enabled,
        column_keys=cached.column_keys,
        table_id=cached.table_id,
        raw_values=dict(cached.raw_values),
        computed=dict(cached.computed),
    )


def _cached_from_latest(latest: LatestByCode) -> CachedLatest:
    """将按编码查询的最新值视图转换为可缓存快照。Args: latest。"""
    raw_values = (
        dict(latest.raw_values)
        if latest.raw_values is not None
        else dict(latest.values)
    )
    computed = dict(latest.computed) if latest.computed is not None else {}
    return CachedLatest(
        table_id=latest.table_id,
        ts=latest.ts,
        raw_values=raw_values,
        computed=computed,
        collect_mode=latest.collect_mode,
        collect_interval_ms=latest.collect_interval_ms,
        is_enabled=latest.is_enabled,
        column_keys=latest.column_keys,
    )


def _latest_from_parts(
    table: DatasetTable,
    column_keys: frozenset[str],
    record: DatasetRecord | None,
) -> LatestByCode:
    """由台账定义、列集合与最新记录构造最新值视图。

    Args: table, column_keys, record。
    """
    raw_values = {} if record is None else effective_values(record)
    computed = {} if record is None else dict(record.computed_json or {})
    return LatestByCode(
        ts=None if record is None else record.ts,
        values={**raw_values, **computed},
        collect_mode=table.collect_mode,
        collect_interval_ms=table.collect_interval_ms,
        is_enabled=table.is_enabled,
        column_keys=column_keys,
        table_id=table.id,
        raw_values=raw_values,
        computed=computed,
    )


async def read_latest_by_code(
    session: AsyncSession,
    *,
    code: str,
    cache: DatasetLatestCache | None = None,
) -> LatestByCode | None:
    """按台账编码读取最新生效值及采集配置信息。

    Args: session, code, cache。
    """
    if cache is not None:
        cached = await cache.get(code)
        if cached is not None:
            return _latest_from_cached(cached)
    table = await table_crud.get_by_code(session, code)
    if table is None:
        return None
    columns = await column_crud.list_by_table(session, table.id)
    record = await record_crud.latest(session, table.id)
    found = _latest_from_parts(
        table, frozenset(item.key for item in columns), record
    )
    if cache is not None:
        await cache.set(code, _cached_from_latest(found))
    return found


async def read_latest_by_codes(
    session: AsyncSession,
    *,
    codes: Sequence[str],
    cache: DatasetLatestCache | None = None,
) -> dict[str, LatestByCode]:
    """按台账编码集合批量读取最新生效值及采集配置信息。

    Args: session, codes, cache。
    """
    return await _read_latest_by_unique_codes(
        session, unique=list(dict.fromkeys(codes)), cache=cache
    )


async def _read_latest_by_unique_codes(
    session: AsyncSession,
    *,
    unique: list[str],
    cache: DatasetLatestCache | None = None,
) -> dict[str, LatestByCode]:
    """按已去重的台账编码列表批量读取最新生效值及采集配置信息。

    Args: session, unique, cache。
    """
    if not unique:
        return {}
    found: dict[str, LatestByCode] = {}
    missed: list[str] = []
    for code in unique:
        cached = None if cache is None else await cache.get(code)
        if cached is not None:
            found[code] = _latest_from_cached(cached)
        else:
            missed.append(code)
    if not missed:
        return found
    tables = await table_crud.get_by_codes(session, missed)
    if not tables:
        return found
    table_ids = [table.id for table in tables]
    columns = await column_crud.list_by_tables(session, set(table_ids))
    columns_by_table: dict[uuid.UUID, set[str]] = {
        table_id: set() for table_id in table_ids
    }
    for column in columns:
        columns_by_table.setdefault(column.table_id, set()).add(column.key)
    records = await record_crud.latest_by_tables(session, table_ids)
    for table in tables:
        entry = _latest_from_parts(
            table,
            frozenset(columns_by_table.get(table.id, set())),
            records.get(table.id),
        )
        found[table.code] = entry
        if cache is not None:
            await cache.set(table.code, _cached_from_latest(entry))
    return found


async def read_batch_latest_by_codes(
    session: AsyncSession,
    *,
    codes: Sequence[str],
    cache: DatasetLatestCache | None = None,
) -> BatchLatestOut:
    """按台账编码列表批量读取最新值响应。

    Args: session, codes, cache。
    """
    unique = list(dict.fromkeys(codes))
    found = await _read_latest_by_unique_codes(
        session, unique=unique, cache=cache
    )
    items: list[BatchLatestItemOut] = []
    for code in unique:
        entry = found.get(code)
        if entry is None:
            items.append(BatchLatestItemOut(code=code, is_missing=True))
            continue
        raw_values = (
            dict(entry.raw_values)
            if entry.raw_values is not None
            else dict(entry.values)
        )
        computed = dict(entry.computed) if entry.computed is not None else {}
        items.append(
            BatchLatestItemOut(
                code=code,
                table_id=entry.table_id,
                collect_mode=as_collect_mode(entry.collect_mode),
                collect_interval_ms=entry.collect_interval_ms,
                is_enabled=entry.is_enabled,
                ts=entry.ts,
                values=raw_values,
                computed=computed,
                column_keys=sorted(entry.column_keys),
                is_missing=False,
            )
        )
    return BatchLatestOut(items=items)


async def read_series(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    keys: list[str],
    filters: RecordFilters,
) -> SeriesOut:
    """查询指定列在时间范围内按升序排列的时间序列。

    Args: session, table_id, keys, filters。
    """
    table = await require_table(session, table_id)
    wanted = _require_keys(keys)
    fetched = await record_crud.scan_newest_picked(
        session,
        window=RecordWindow(
            table_id=table.id, since=filters.since, until=filters.until
        ),
        keys=wanted,
        limit=MAX_SERIES_ROWS,
    )
    series: dict[str, list[DatasetSeriesPointOut]] = {key: [] for key in wanted}
    for row in reversed(fetched[:MAX_SERIES_ROWS]):
        merged = merge_effective(row.values, row.overrides, row.computed)
        for key in wanted:
            value = merged.get(key)
            if value is not None:
                series[key].append(
                    DatasetSeriesPointOut(ts=row.ts, value=value)
                )
    return SeriesOut(
        series=series,
        is_truncated=len(fetched) > MAX_SERIES_ROWS,
        limit=MAX_SERIES_ROWS,
    )


def _require_keys(keys: list[str]) -> list[str]:
    """校验并清理请求的列名列表，至少包含一个有效列名。

    Args: keys。
    """
    wanted = [item.strip() for item in keys if item.strip()]
    if wanted:
        return wanted
    raise ValidationFailed(
        "至少要点名一列",
        details=(
            FieldError(
                field="keys",
                code="empty_keys",
                message="用重复的 keys 参数点名要取的列",
            ),
        ),
    )


def _next_cursor(scan: WindowScan) -> str | None:
    """根据扫描结果生成下一页分页游标。

    Args: scan。
    """
    if not scan.is_truncated or not scan.rows:
        return None
    last = scan.rows[-1]
    return encode_cursor(
        {_CURSOR_TS: last.ts.isoformat(), _CURSOR_ROW: str(last.row_id)}
    )


def _anchor_of(after: str | None) -> tuple[datetime, uuid.UUID] | None:
    """将分页游标字符串解析为时间戳与行标识锚点。

    Args: after。
    """
    if after is None:
        return None
    payload = decode_cursor(after)
    try:
        moment = datetime.fromisoformat(payload[_CURSOR_TS])
        if moment.tzinfo is None:
            raise ValueError("游标时间戳缺少时区")
        return to_utc(moment), uuid.UUID(payload[_CURSOR_ROW])
    except (KeyError, ValueError, OverflowError) as error:
        raise ValidationFailed(
            "游标不可解析",
            details=(
                FieldError(
                    field="after",
                    code="invalid_cursor",
                    message="游标不可解析，请从上一页响应里原样带回",
                ),
            ),
        ) from error

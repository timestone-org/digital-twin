"""提供台账记录分页查询、最新值读取与时间序列查询服务。"""

import uuid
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
from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.dataset.schemas import (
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


async def read_latest_by_code(
    session: AsyncSession, *, code: str
) -> LatestByCode | None:
    """按台账编码读取最新生效值及采集配置信息。

    Args: session, code。
    """
    table = await table_crud.get_by_code(session, code)
    if table is None:
        return None
    columns = await column_crud.list_by_table(session, table.id)
    latest = await read_latest(session, table_id=table.id)
    return LatestByCode(
        ts=latest.ts,
        values={**latest.values, **latest.computed},
        collect_mode=table.collect_mode,
        collect_interval_ms=table.collect_interval_ms,
        is_enabled=table.is_enabled,
        column_keys=frozenset(item.key for item in columns),
    )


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

"""提供点位历史读数查询、窗口聚合与最新样本读取能力。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from lib.errors.base import FieldError
from lib.utils.timeutils import to_utc
from lib.web import CursorPage, CursorParams, decode_cursor, encode_cursor
from lib.web.pagination import CURSOR_FIELD, MAX_PAGE_SIZE
from platform_server.apps.collect.crud import (
    HistoryCursor,
    HistorySource,
    HistoryWindow,
    PointRef,
    build_aggregate_query,
    build_range_query,
)
from platform_server.apps.collect.crud.history import latest_row
from platform_server.apps.collect.errors import HistoryQueryInvalid
from platform_server.apps.collect.schemas import (
    AGGREGATE_SQL,
    AGGREGATES,
    AggregateBucketOut,
    AggregateIn,
    AggregateOut,
    HistoryPointOut,
)
from platform_server.apps.collect.services.history_reader import (
    StructuredHistoryReader,
)
from timeseries import (
    InvalidNodeKey,
    compose_node_key,
    normalize_quality,
    read_value,
    split_node_key,
)

_CURSOR_TS = "ts"  # 游标锚点时间戳键
_CURSOR_SOURCE = "source_id"  # 游标锚点数据源标识键
_CURSOR_CODE = "point_code"  # 游标锚点点位编码键
_INTERVAL_UNITS: dict[str, str] = {  # 聚合窗口后缀到时间单位的映射
    "s": "seconds",
    "m": "minutes",
    "h": "hours",
    "d": "days",
}


@dataclass(frozen=True)
class HistoryQuery:
    """已校验的历史查询参数。"""

    node_keys: tuple[str, ...]
    range_start: datetime
    range_end: datetime
    points: tuple[PointRef, ...]


async def read_history(
    source: HistorySource, *, query: HistoryQuery, page: CursorParams
) -> CursorPage[HistoryPointOut]:
    """分页查询历史读数。Args: source, query, page。"""
    window = _window(query, row_limit=page.limit + 1)
    cursor = _cursor_of(page.after)
    if isinstance(source, StructuredHistoryReader):
        rows = await source.read_range(window, cursor)
    else:
        sql, params = build_range_query(window, cursor)
        rows = await source.fetch_all(sql, params)
    has_more = len(rows) > page.limit
    page_rows = rows[: page.limit]
    readings = [_to_reading(row) for row in page_rows]
    next_cursor = None
    if has_more:
        last_row = page_rows[-1]
        next_cursor = _next_cursor(
            readings[-1].ts,
            _as_uuid(last_row["source_id"]),
            str(last_row["point_code"]),
        )
    return CursorPage[HistoryPointOut](
        items=readings,
        next=next_cursor,
        has_more=has_more,
    )


async def aggregate_history(
    source: HistorySource, *, payload: AggregateIn, default_timezone: str
) -> AggregateOut:
    """按时间窗口分桶聚合历史读数。Args: source, payload, default_timezone。"""
    _reject_unknown_aggregate(payload.aggregate)
    interval = _parse_interval(payload.interval)
    timezone = payload.timezone or default_timezone
    _reject_unknown_timezone(timezone)
    query = build_query(
        node_keys=payload.node_keys,
        range_start=payload.range_start,
        range_end=payload.range_end,
    )
    cap = _bucket_limit(payload)
    window = _window(query, row_limit=cap + 1)
    if isinstance(source, StructuredHistoryReader):
        rows = await source.aggregate_buckets(
            window,
            aggregate=payload.aggregate,
            interval=interval,
            timezone=timezone,
        )
    else:
        sql, params = build_aggregate_query(
            window,
            aggregate_sql=AGGREGATE_SQL[payload.aggregate],
            interval=interval,
            timezone=timezone,
        )
        rows = await source.fetch_all(sql, params)
    return AggregateOut(
        items=[_to_bucket(row) for row in rows[:cap]],
        interval=payload.interval,
        aggregate=payload.aggregate,
        timezone=timezone,
        is_truncated=len(rows) > cap,
    )


async def latest_record(
    source: HistorySource, node_key: str
) -> HistoryPointOut | None:
    """按点位标识读取最新保留样本。Args: source, node_key。"""
    ref = _parse_point_ref("node_key", node_key)
    row = (
        await source.read_latest(ref)
        if isinstance(source, StructuredHistoryReader)
        else await latest_row(source, ref)
    )
    return _to_reading(row) if row is not None else None


async def latest_records(
    source: HistorySource, node_keys: Sequence[str]
) -> dict[str, HistoryPointOut]:
    """批量读取多个点位标识的最新保留样本。Args: source, node_keys。"""
    unique = list(dict.fromkeys(node_keys))
    if not unique:
        return {}
    if isinstance(source, StructuredHistoryReader):
        refs: list[PointRef] = []
        key_by_pair: dict[tuple[uuid.UUID, str], str] = {}
        for position, node_key in enumerate(unique):
            ref = _parse_point_ref(f"node_keys[{position}]", node_key)
            refs.append(ref)
            key_by_pair[(ref.source_id, ref.point_code)] = node_key
        rows = await source.read_latest_many(refs)
        return {
            key_by_pair[pair]: _to_reading(row)
            for pair, row in rows.items()
            if pair in key_by_pair
        }
    found: dict[str, HistoryPointOut] = {}
    for node_key in unique:
        point = await latest_record(source, node_key)
        if point is not None:
            found[node_key] = point
    return found


def build_query(
    *,
    node_keys: Sequence[str],
    range_start: datetime,
    range_end: datetime,
) -> HistoryQuery:
    """校验并构建有界历史查询参数。Args: node_keys, range_start, range_end。"""
    if range_end <= range_start:
        raise HistoryQueryInvalid(
            "查询区间为空",
            details=(
                FieldError(
                    field="range_end",
                    code="empty_range",
                    message="结束时刻必须晚于开始时刻",
                ),
            ),
        )
    points = tuple(
        _parse_point_ref(f"node_keys[{position}]", node_key)
        for position, node_key in enumerate(node_keys)
    )
    return HistoryQuery(
        node_keys=tuple(node_keys),
        range_start=range_start,
        range_end=range_end,
        points=points,
    )


def parse_moment(raw: str, field: str) -> datetime:
    """将带时区的时刻字符串解析为 datetime。Args: raw, field。"""
    try:
        moment = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError as error:
        raise HistoryQueryInvalid(
            "时刻格式不合法",
            details=(
                FieldError(
                    field=field,
                    code="invalid_format",
                    message="应为 RFC3339 时间，例如 2026-08-14T00:00:00Z",
                ),
            ),
        ) from error
    if moment.tzinfo is None:
        raise HistoryQueryInvalid(
            "时刻必须带时区",
            details=(
                FieldError(
                    field=field,
                    code="missing_timezone",
                    message="应为 UTC 时刻并以 Z 结尾",
                ),
            ),
        )
    return moment


def _reject_unknown_aggregate(aggregate: str) -> None:
    """校验聚合函数是否在支持白名单内。Args: aggregate。"""
    if aggregate in AGGREGATES:
        return
    raise HistoryQueryInvalid(
        "不支持的聚合函数",
        details=(
            FieldError(
                field="aggregate",
                code="unsupported_aggregate",
                message=f"只支持：{'、'.join(AGGREGATES)}",
            ),
        ),
    )


def _parse_interval(interval: str) -> timedelta:
    """校验并将窗口宽度字符串解析为正时间跨度。Args: interval。"""
    amount = int(interval[:-1])
    if amount <= 0:
        raise HistoryQueryInvalid(
            "聚合窗口必须大于零",
            details=(
                FieldError(
                    field="interval",
                    code="empty_interval",
                    message="窗口宽度要写成正数加单位，例如 15m",
                ),
            ),
        )
    return timedelta(**{_INTERVAL_UNITS[interval[-1]]: amount})


def _reject_unknown_timezone(timezone: str) -> None:
    """校验 IANA 时区名称是否合法。Args: timezone。"""
    try:
        ZoneInfo(timezone)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise HistoryQueryInvalid(
            "时区不合法",
            details=(
                FieldError(
                    field="timezone",
                    code="unknown_timezone",
                    message="应为 IANA 时区名，例如 Asia/Shanghai",
                ),
            ),
        ) from error


def _parse_point_ref(field: str, node_key: str) -> PointRef:
    """校验并将点位标识拆解为点位引用。Args: field, node_key。"""
    try:
        source_id, point_code = split_node_key(node_key)
    except InvalidNodeKey as error:
        raise HistoryQueryInvalid(
            "点位标识不合法",
            details=(
                FieldError(
                    field=field,
                    code="invalid_node_key",
                    message="应为 `{数据源 id}:{点位编码}`",
                ),
            ),
        ) from error
    return PointRef(source_id=source_id, point_code=point_code)


def _window(query: HistoryQuery, *, row_limit: int) -> HistoryWindow:
    """将查询参数与行数上限组装为查询窗口。Args: query, row_limit。"""
    return HistoryWindow(
        points=query.points,
        range_start=to_utc(query.range_start),
        range_end=to_utc(query.range_end),
        row_limit=row_limit,
    )


def _bucket_limit(payload: AggregateIn) -> int:
    """计算单次聚合允许返回的最大桶数。Args: payload。"""
    return MAX_PAGE_SIZE * len(payload.node_keys)


def _cursor_of(after: str | None) -> HistoryCursor | None:
    """将不透明游标字符串解析为查询锚点。Args: after。"""
    if after is None:
        return None
    payload = decode_cursor(after)
    point_code = payload.get(_CURSOR_CODE, "")
    if not point_code:
        raise _invalid_cursor()
    return HistoryCursor(
        ts=_cursor_moment(payload.get(_CURSOR_TS, "")),
        source_id=_cursor_source(payload.get(_CURSOR_SOURCE, "")),
        point_code=point_code,
    )


def _cursor_moment(raw: str) -> datetime:
    """将游标时间戳解析为 UTC 时刻。Args: raw。"""
    try:
        moment = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError as error:
        raise _invalid_cursor() from error
    return to_utc(moment)


def _cursor_source(raw: str) -> str:
    """校验并规范化游标中的数据源标识。Args: raw。"""
    try:
        return str(uuid.UUID(raw))
    except ValueError as error:
        raise _invalid_cursor() from error


def _invalid_cursor() -> HistoryQueryInvalid:
    """构造游标不可解析的参数校验异常。"""
    return HistoryQueryInvalid(
        "游标不可解析",
        details=(
            FieldError(
                field=CURSOR_FIELD,
                code="invalid_cursor",
                message="游标不可解析，请从上一页响应里原样带回",
            ),
        ),
    )


def _next_cursor(ts: datetime, source_id: uuid.UUID, point_code: str) -> str:
    """根据当前页末行生成下一页游标。Args: ts, source_id, point_code。"""
    return encode_cursor(
        {
            _CURSOR_TS: to_utc(ts).isoformat(),
            _CURSOR_SOURCE: str(source_id),
            _CURSOR_CODE: point_code,
        }
    )


def _to_reading(row: dict[str, object]) -> HistoryPointOut:
    """将归档记录转换为对外历史读数对象。Args: row。"""
    return HistoryPointOut(
        node_key=compose_node_key(
            _as_uuid(row["source_id"]), str(row["point_code"])
        ),
        ts=_as_time(row["ts"]),
        value=read_value(_as_number(row["value_num"]), _as_text(row)),
        quality=normalize_quality(row["quality"]),
    )


def _to_bucket(row: dict[str, object]) -> AggregateBucketOut:
    """将聚合结果行转换为对外聚合桶对象。Args: row。"""
    return AggregateBucketOut(
        node_key=compose_node_key(
            _as_uuid(row["source_id"]), str(row["point_code"])
        ),
        bucket_start=_as_time(row["bucket_start"]),
        value=_as_number(row["bucket_value"]),
        sample_count=int(str(row["sample_count"])),
    )


def _as_uuid(value: object) -> uuid.UUID:
    """将原始值转换为 UUID。Args: value。"""
    return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))


def _as_time(value: object) -> datetime:
    """将原始值转换为 datetime。Args: value。"""
    if isinstance(value, datetime):
        return value
    return datetime.fromisoformat(str(value))


def _as_number(value: object) -> float | None:
    """将数值型原始值转换为浮点数。Args: value。"""
    return float(value) if isinstance(value, int | float) else None


def _as_text(row: dict[str, object]) -> str | None:
    """提取行中的文本值字段。Args: row。"""
    value = row.get("value_text")
    return str(value) if isinstance(value, str) else None

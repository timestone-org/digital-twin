"""报告采集点位实时快照与历史归档数据读取。"""

import math
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Protocol
from zoneinfo import ZoneInfo

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.collect.services import (
    PointReading,
    PointSpec,
    SnapshotSource,
    StructuredHistoryReader,
    read_point_specs,
)
from platform_server.apps.dataset.services import ColumnSpec, EffectiveRow
from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.schemas.collect_source import (
    CollectBucket,
    ReportCollectPoint,
    ReportCollectSource,
)
from platform_server.apps.report.schemas.common import Aggregation, Granularity
from platform_server.apps.report.services.period import (
    WindowOptions,
    resolve_window,
)
from platform_server.apps.report.services.source import SourceData
from timeseries import InvalidNodeKey, split_node_key

MAX_COLLECT_ROWS = 20_000  # 归档查询最大返回行数
_BUCKET_WIDTHS: dict[str, timedelta] = {  # 归档时间桶宽度映射
    "minute": timedelta(minutes=1),
    "hour": timedelta(hours=1),
    "day": timedelta(days=1),
}
_NUMERIC_AGG_SQL: dict[Aggregation, str] = {  # 数值列聚合表达式白名单
    "avg": "AVG(value_num)",
    "min": "MIN(value_num)",
    "max": "MAX(value_num)",
    "sum": "SUM(value_num)",
    "count": "COUNT(*)",
    "first": "first(value_num, ts) FILTER (WHERE value_num IS NOT NULL)",
    "last": "last(value_num, ts) FILTER (WHERE value_num IS NOT NULL)",
    "delta": (
        "(last(value_num, ts) FILTER (WHERE value_num IS NOT NULL) "
        "- first(value_num, ts) FILTER (WHERE value_num IS NOT NULL))"
    ),
}
_TEXT_AGG_SQL: dict[Aggregation, str] = {  # 文本列聚合表达式白名单
    "first": "first(value_text, ts) FILTER (WHERE value_text IS NOT NULL)",
    "last": "last(value_text, ts) FILTER (WHERE value_text IS NOT NULL)",
}


class HistoryReader(Protocol):
    """历史归档只读查询协议。"""

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """执行只读查询并返回记录列表。Args: sql, params。"""
        ...


class OnlineSourcesReader(Protocol):
    """采集数据源在线状态只读协议。"""

    async def online_ids(
        self, source_ids: Sequence[uuid.UUID]
    ) -> frozenset[uuid.UUID]:
        """返回指定数据源中处于在线状态的标识集合。Args: source_ids。"""
        ...


@dataclass(frozen=True)
class CollectPorts:
    """采集实时与历史数据的只读端口集合。"""

    snapshots: SnapshotSource | None = None
    history: HistoryReader | None = None
    states: OnlineSourcesReader | None = None


async def load_collect_specs(
    session: AsyncSession, sources: Sequence[ReportCollectSource]
) -> dict[str, PointSpec]:
    """批量读取引用点位的元数据。Args: session, sources。"""
    keys = [point.node_key for source in sources for point in source.points]
    if not keys:
        return {}
    return await read_point_specs(session, keys)


def _column_type(spec: PointSpec | None) -> str:
    """将点位数据类型映射为报告列类型。Args: spec。"""
    if spec is None:
        return "number"
    if spec.data_type in ("float", "int"):
        return "number"
    if spec.data_type == "bool":
        return "boolean"
    return "text"


def _columns_for(
    source: ReportCollectSource, specs: Mapping[str, PointSpec]
) -> tuple[ColumnSpec, ...]:
    """生成采集来源的列定义列表。Args: source, specs。"""
    return tuple(
        ColumnSpec(
            key=point.key,
            name=point.name,
            data_type=_column_type(specs.get(point.node_key)),
            unit=point.unit
            or (specs[point.node_key].unit if point.node_key in specs else ""),
        )
        for point in source.points
    )


def _coerce_number(raw: object) -> Decimal | None:
    """将原始值收敛为有限十进制数。Args: raw。"""
    if isinstance(raw, bool):
        return None
    if isinstance(raw, Decimal):
        return raw if raw.is_finite() else None
    if isinstance(raw, int):
        return Decimal(raw)
    if isinstance(raw, float):
        return Decimal(str(raw)) if math.isfinite(raw) else None
    return None


def _coerce_bool(raw: object) -> bool | None:
    """将原始值收敛为布尔值。Args: raw。"""
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, str):
        lowered = raw.strip().casefold()
        return (
            True
            if lowered in ("true", "1")
            else (False if lowered in ("false", "0") else None)
        )
    if isinstance(raw, (int, float)):
        return bool(raw)
    return None


def _coerce_value(raw: object, data_type: str) -> object:
    """按目标列类型转换原始值。Args: raw, data_type。"""
    if raw is None:
        return None
    if data_type == "number":
        return _coerce_number(raw)
    if data_type == "boolean":
        return _coerce_bool(raw)
    return str(raw)


def _parse_pairs(
    points: Sequence[ReportCollectPoint],
) -> tuple[
    list[tuple[uuid.UUID, str]],
    dict[tuple[uuid.UUID, str], list[ReportCollectPoint]],
]:
    """解析点位身份并按来源与编码分组。Args: points。"""
    pairs: list[tuple[uuid.UUID, str]] = []
    by_pair: dict[tuple[uuid.UUID, str], list[ReportCollectPoint]] = {}
    for point in points:
        try:
            source_id, code = split_node_key(point.node_key)
        except InvalidNodeKey as error:
            raise ReportInvalid(
                f"采集点位「{point.name}」身份格式无效：{point.node_key}"
            ) from error
        pair = (source_id, code)
        if pair not in by_pair:
            pairs.append(pair)
        by_pair.setdefault(pair, []).append(point)
    return pairs, by_pair


async def _fetch_live(
    source: ReportCollectSource,
    specs: Mapping[str, PointSpec],
    ports: CollectPorts,
) -> SourceData:
    """读取采集点位实时快照。Args: source, specs, ports。"""
    if ports.snapshots is None:
        raise ReportInvalid("当前运行环境未装配采集实时快照读侧")
    pairs, _ = _parse_pairs(source.points)
    node_keys = [point.node_key for point in source.points]
    readings: dict[str, PointReading] = await ports.snapshots.read(node_keys)
    source_ids = list({source_id for source_id, _ in pairs})
    online = (
        await ports.states.online_ids(source_ids)
        if ports.states is not None
        else frozenset(source_ids)
    )
    columns = _columns_for(source, specs)
    kinds = {column.key: column.data_type for column in columns}
    values: dict[str, object] = {}
    latest_ts_ms = 0
    is_stale = False
    for point in source.points:
        reading = readings.get(point.node_key)
        if reading is None:
            values[point.key] = None
            continue
        source_id, _ = split_node_key(point.node_key)
        if source_id not in online or not reading.is_current:
            is_stale = True
        latest_ts_ms = max(latest_ts_ms, reading.timestamp_ms)
        values[point.key] = _coerce_value(reading.value, kinds[point.key])
    stamp = (
        datetime.fromtimestamp(latest_ts_ms / 1000.0, tz=UTC)
        if latest_ts_ms > 0
        else datetime.now(UTC)
    )
    return SourceData(
        rows=(
            EffectiveRow(
                ts=stamp, source=f"collect:{source.code}", values=values
            ),
        ),
        columns=columns,
        is_truncated=False,
        is_stale=is_stale,
    )


def _archive_sql(
    pairs: Sequence[tuple[uuid.UUID, str]],
    bucket: CollectBucket,
    agg: Aggregation,
    since: datetime,
    until: datetime,
    timezone: str,
) -> tuple[str, dict[str, object]]:
    """构造归档查询语句与绑定参数。

    Args: pairs, bucket, agg, since, until, timezone。
    """
    params: dict[str, object] = {
        "since": since,
        "until": until,
        "row_limit": MAX_COLLECT_ROWS + 1,
    }
    predicates: list[str] = []
    for index, (source_id, code) in enumerate(pairs):
        params[f"s{index}"] = source_id
        params[f"c{index}"] = code
        predicates.append(f"(source_id = :s{index} AND point_code = :c{index})")
    where_points = " OR ".join(predicates)
    if bucket == "raw":
        sql = (
            "SELECT ts AS bucket_ts, source_id, point_code, "  # noqa: S608
            "value_num, value_text "
            "FROM collect.point_history "
            f"WHERE ({where_points}) AND ts >= :since AND ts < :until "
            "ORDER BY ts ASC, source_id ASC, point_code ASC "
            "LIMIT :row_limit"
        )
        return sql, params
    params["tz"] = timezone
    if bucket == "month":
        bucket_expr = (
            "date_trunc('month', ts AT TIME ZONE :tz) AT TIME ZONE :tz"
        )
    else:
        params["bucket_width"] = _BUCKET_WIDTHS[bucket]
        bucket_expr = (
            "time_bucket(CAST(:bucket_width AS interval), ts, timezone => :tz)"
        )
    num_expr = _NUMERIC_AGG_SQL[agg]
    text_expr = _TEXT_AGG_SQL.get(agg, "NULL::text")
    sql = (
        f"SELECT {bucket_expr} AS bucket_ts, "  # noqa: S608
        "source_id, point_code, "
        f"{num_expr} AS value_num, {text_expr} AS value_text "
        "FROM collect.point_history "
        f"WHERE ({where_points}) AND ts >= :since AND ts < :until "
        "GROUP BY 1, source_id, point_code "
        "ORDER BY 1 ASC, source_id ASC, point_code ASC "
        "LIMIT :row_limit"
    )
    return sql, params


async def _fetch_archive(
    source: ReportCollectSource,
    specs: Mapping[str, PointSpec],
    ports: CollectPorts,
    period: str,
    granularity: Granularity,
    timezone: str,
) -> SourceData:
    """读取时间窗口内的归档历史数据。

    Args: source, specs, ports, period, granularity, timezone。
    """
    if ports.history is None:
        raise ReportInvalid("当前运行环境未装配采集归档历史只读连接")
    zone = ZoneInfo(timezone)
    try:
        since, until = resolve_window(
            period,
            granularity,
            zone,
            WindowOptions(offset=source.offset, window=source.window),
        )
    except ValueError as error:
        raise ReportInvalid("采集数据来源的报告期或窗口配置无效") from error
    pairs, by_pair = _parse_pairs(source.points)
    if isinstance(ports.history, StructuredHistoryReader):
        raw_rows = await ports.history.read_report_archive(
            pairs=pairs,
            bucket=source.bucket,
            agg=source.agg,
            since=since,
            until=until,
            timezone=timezone,
            row_limit=MAX_COLLECT_ROWS + 1,
        )
    else:
        sql, params = _archive_sql(
            pairs, source.bucket, source.agg, since, until, timezone
        )
        raw_rows = await ports.history.fetch_all(sql, params)
    is_truncated = len(raw_rows) > MAX_COLLECT_ROWS
    kept = raw_rows[:MAX_COLLECT_ROWS]
    columns = _columns_for(source, specs)
    kinds = {column.key: column.data_type for column in columns}
    grouped: dict[datetime, dict[str, object]] = {}
    for record in kept:
        stamp = record.get("bucket_ts")
        source_id = record.get("source_id")
        point_code = record.get("point_code")
        if not isinstance(stamp, datetime) or not isinstance(point_code, str):
            continue
        uid = (
            source_id
            if isinstance(source_id, uuid.UUID)
            else uuid.UUID(str(source_id))
        )
        matched = by_pair.get((uid, point_code), ())
        bucket_row = grouped.setdefault(
            stamp.astimezone(UTC), {column.key: None for column in columns}
        )
        raw_num = record.get("value_num")
        raw_text = record.get("value_text")
        for point in matched:
            kind = kinds[point.key]
            raw_val = (
                raw_num
                if kind == "number"
                else (raw_text if raw_text is not None else raw_num)
            )
            bucket_row[point.key] = _coerce_value(raw_val, kind)
    rows = tuple(
        EffectiveRow(ts=stamp, source=f"collect:{source.code}", values=values)
        for stamp, values in sorted(grouped.items())
    )
    return SourceData(
        rows=rows,
        columns=columns,
        is_truncated=is_truncated,
        is_stale=False,
    )


async def fetch_collect_source(
    source: ReportCollectSource,
    specs: Mapping[str, PointSpec],
    ports: CollectPorts,
    period: str,
    granularity: Granularity,
    timezone: str,
) -> SourceData:
    """获取单个采集实时快照或归档历史数据。

    Args: source, specs, ports, period, granularity, timezone。
    """
    missing = [
        point.name for point in source.points if point.node_key not in specs
    ]
    if missing and specs:
        raise ReportInvalid(
            f"采集来源「{source.name}」包含不存在的点位：{missing[0]}"
        )
    if source.mode == "live":
        return await _fetch_live(source, specs, ports)
    return await _fetch_archive(
        source, specs, ports, period, granularity, timezone
    )


async def fetch_collect_sources(
    sources: Sequence[ReportCollectSource],
    specs: Mapping[str, PointSpec],
    ports: CollectPorts,
    period: str,
    granularity: Granularity,
    timezone: str,
) -> dict[str, SourceData]:
    """批量获取采集实时快照或归档历史数据。

    Args: sources, specs, ports, period, granularity, timezone。
    """
    found: dict[str, SourceData] = {}
    for source in sources:
        found[f"collect:{source.code}"] = await fetch_collect_source(
            source, specs, ports, period, granularity, timezone
        )
    return found

"""报告采集点位取数适配：支持 Redis 实时快照与跨 schema 归档历史读取。

仅经 `apps/collect/services` 公开面与独立只读连接池读取，不建立现场连接，
且全部 Redis 与归档读操作在主事务外执行（ADR-0001 / ADR-0003 / 平台 ADR-0019）。
"""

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
from timeseries import InvalidNodeKey, compose_node_key, split_node_key

MAX_COLLECT_ROWS = 20_000
_BUCKET_WIDTHS: dict[str, timedelta] = {
    "minute": timedelta(minutes=1),
    "hour": timedelta(hours=1),
    "day": timedelta(days=1),
}
_NUMERIC_AGG_SQL: dict[Aggregation, str] = {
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
_TEXT_AGG_SQL: dict[Aggregation, str] = {
    "first": "first(value_text, ts) FILTER (WHERE value_text IS NOT NULL)",
    "last": "last(value_text, ts) FILTER (WHERE value_text IS NOT NULL)",
}


class HistoryReader(Protocol):
    """跨 schema 只读执行器窄协议（真实现为 `ReadOnlyHistorySource`）。"""

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]: ...


class OnlineSourcesReader(Protocol):
    """采集数据源在线态只读窄协议（真实现为 `SourceStateSource`）。"""

    async def online_ids(
        self, source_ids: Sequence[uuid.UUID]
    ) -> frozenset[uuid.UUID]: ...


@dataclass(frozen=True)
class CollectPorts:
    """报告侧消费采集运行态与归档历史的只读端口集合。"""

    snapshots: SnapshotSource | None = None
    history: HistoryReader | None = None
    states: OnlineSourcesReader | None = None


async def load_collect_specs(
    session: AsyncSession, sources: Sequence[ReportCollectSource]
) -> dict[str, PointSpec]:
    """在平台短事务内批量读取所有引用点位的元数据。Args: session, sources。"""
    keys = [point.node_key for source in sources for point in source.points]
    if not keys:
        return {}
    return await read_point_specs(session, keys)


def _column_type(spec: PointSpec | None) -> str:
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
        # 占位符名与固定表名由代码生成，取值全走参数绑定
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
    # 聚合表达式来自代码白名单，用户取值均参数绑定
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


async def fetch_collect_sources(
    sources: Sequence[ReportCollectSource],
    specs: Mapping[str, PointSpec],
    ports: CollectPorts,
    period: str,
    granularity: Granularity,
    timezone: str,
) -> dict[str, SourceData]:
    """在业务事务外批量获取采集实时快照或归档历史数据。

    Args: sources, specs, ports, period, granularity, timezone。
    """
    found: dict[str, SourceData] = {}
    for source in sources:
        missing = [
            point.name for point in source.points if point.node_key not in specs
        ]
        if missing and specs:
            raise ReportInvalid(
                f"采集来源「{source.name}」包含不存在的点位：{missing[0]}"
            )
        if source.mode == "live":
            found[f"collect:{source.code}"] = await _fetch_live(
                source, specs, ports
            )
        else:
            found[f"collect:{source.code}"] = await _fetch_archive(
                source, specs, ports, period, granularity, timezone
            )
    return found


def point_node_key(source_id: uuid.UUID, code: str) -> str:
    """拼装点位身份，供测试与外部调用保持统一口径。Args: source_id, code。"""
    return compose_node_key(source_id, code)

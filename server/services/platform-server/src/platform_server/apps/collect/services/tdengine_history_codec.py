"""提供 TDengine 点位历史查询的目标编排、元组解码与八档结果映射纯函数。"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from types import MappingProxyType

from lib.db import (
    datetime_to_us,
    parse_tdengine_timestamp,
    quote_tdengine_ident,
    quote_tdengine_str,
)
from platform_server.apps.collect.crud import HistoryCursor
from platform_server.apps.collect.services.tdengine_buckets import (
    BucketAccumulator,
)
from timeseries import TDENGINE_POINT_HISTORY_STABLE, point_subtable_name

STABLE_SQL = quote_tdengine_ident(  # 点位历史超级表引用名
    TDENGINE_POINT_HISTORY_STABLE
)
REPORT_BUCKET_WIDTHS: Mapping[str, timedelta] = MappingProxyType(  # 报告桶宽
    {
        "minute": timedelta(minutes=1),
        "hour": timedelta(hours=1),
        "day": timedelta(days=1),
    }
)
COLLECT_AGG_EXPRS: Mapping[str, str] = MappingProxyType(  # 历史聚合表达式
    {
        "avg": "AVG(value_num)",
        "count": "COUNT(value_num)",
        "max": "MAX(value_num)",
        "min": "MIN(value_num)",
        "sum": "SUM(value_num)",
    }
)
FULL_AGG_SELECT = (  # 全量八档幺半群下推聚合列清单
    "COUNT(*) AS total_count, "
    "COUNT(value_num) AS num_count, "
    "COUNT(value_text) AS text_count, "
    "SUM(value_num) AS num_sum, "
    "MIN(value_num) AS num_min, "
    "MAX(value_num) AS num_max, "
    "FIRST(value_num) AS first_num, "
    "LAST(value_num) AS last_num, "
    "FIRST(value_text) AS first_text, "
    "LAST(value_text) AS last_text"
)
_REPORT_NUMERIC_AGG_SQL: Mapping[str, str] = MappingProxyType(  # 报告数值聚合
    {
        "avg": "AVG(value_num)",
        "min": "MIN(value_num)",
        "max": "MAX(value_num)",
        "sum": "SUM(value_num)",
        "count": "COUNT(*)",
        "first": "FIRST(value_num)",
        "last": "LAST(value_num)",
    }
)
_REPORT_ACC_EXTRACTORS: Mapping[  # 报告聚合口径到累加器提取器映射
    str, Callable[[BucketAccumulator], tuple[float | int | None, str | None]]
] = MappingProxyType(
    {
        "avg": lambda acc: (acc.average(), None),
        "min": lambda acc: (acc.num_min, None),
        "max": lambda acc: (acc.num_max, None),
        "sum": lambda acc: (acc.numeric_sum(), None),
        "count": lambda acc: (acc.total_count, None),
        "first": lambda acc: (acc.first_num, acc.first_text),
        "last": lambda acc: (acc.last_num, acc.last_text),
        "delta": lambda acc: (acc.in_bucket_delta(), None),
    }
)

type PointIdentity = tuple[uuid.UUID, str]
type RowTuple = tuple[object, ...]


@dataclass(frozen=True)
class PointTarget:
    """描述单个待查点位的身份与确定性 TDengine 子表名。"""

    source_id: uuid.UUID
    source_id_text: str
    point_code: str
    subtable: str


def unique_targets(pairs: Sequence[PointIdentity]) -> list[PointTarget]:
    """按输入顺序去重并生成每个点位对应的子表目标描述。Args: pairs。"""
    seen: set[PointIdentity] = set()
    targets: list[PointTarget] = []
    for source_id, point_code in pairs:
        pair = (source_id, point_code)
        if pair in seen:
            continue
        seen.add(pair)
        targets.append(
            PointTarget(
                source_id=source_id,
                source_id_text=str(source_id),
                point_code=point_code,
                subtable=point_subtable_name(source_id, point_code),
            )
        )
    return targets


def chunk_targets(
    targets: Sequence[PointTarget], size: int
) -> list[Sequence[PointTarget]]:
    """按固定分片大小切分点位目标序列。Args: targets, size。"""
    return [
        targets[offset : offset + size]
        for offset in range(0, len(targets), size)
    ]


def quoted_subtable_filter(targets: Sequence[PointTarget]) -> str:
    """将目标子表名序列格式化为安全的 IN 列表字面量。Args: targets。"""
    return ", ".join(quote_tdengine_str(item.subtable) for item in targets)


def multi_cursor_clause(cursor: HistoryCursor) -> str:
    """构造多点位复合键集翻页的等价布尔展开条件。Args: cursor。"""
    anchor_us = datetime_to_us(cursor.ts)
    anchor_source = quote_tdengine_str(cursor.source_id)
    anchor_code = quote_tdengine_str(cursor.point_code)
    return (
        f"(ts > {anchor_us} OR (ts = {anchor_us} AND "
        f"(source_id > {anchor_source} OR "
        f"(source_id = {anchor_source} AND point_code > {anchor_code}))))"
    )


def decode_sample_tuple(
    row: RowTuple,
    source_id: uuid.UUID,
    point_code: str,
    *,
    offset: int = 0,
) -> dict[str, object]:
    """将四列样本或 LAST_ROW 元组解码为标准历史样本字典。

    Args: row, source_id, point_code, offset。
    """
    raw_quality = row[offset + 3]
    return {
        "source_id": source_id,
        "point_code": point_code,
        "ts": parse_tdengine_timestamp(row[offset]),
        "value_num": as_float(row[offset + 1]),
        "value_text": as_text(row[offset + 2]),
        "quality": "" if raw_quality is None else str(raw_quality),
    }


def decode_super_sample_tuple(
    row: RowTuple, source_cache: Mapping[str, uuid.UUID]
) -> dict[str, object]:
    """将超级表原始样本元组解码为标准历史样本字典。

    Args: row, source_cache。
    """
    raw_source = row[0]
    source_id = (
        raw_source
        if isinstance(raw_source, uuid.UUID)
        else source_cache.get(str(raw_source)) or uuid.UUID(str(raw_source))
    )
    return decode_sample_tuple(row, source_id, str(row[1]), offset=2)


def accumulator_from_tuple(
    row: RowTuple, *, offset: int = 0
) -> BucketAccumulator:
    """将原生八档下推结果元组转换为桶累加器实例。Args: row, offset。"""
    num_sum = as_float(row[offset + 3])
    return BucketAccumulator(
        total_count=as_int(row[offset]),
        num_count=as_int(row[offset + 1]),
        text_count=as_int(row[offset + 2]),
        num_sum=0.0 if num_sum is None else num_sum,
        num_min=as_float(row[offset + 4]),
        num_max=as_float(row[offset + 5]),
        first_num=as_float(row[offset + 6]),
        last_num=as_float(row[offset + 7]),
        first_text=as_text(row[offset + 8]),
        last_text=as_text(row[offset + 9]),
    )


def collect_bucket_value(
    aggregate: str, acc: BucketAccumulator
) -> float | None:
    """按采集历史聚合口径从桶累加器提取标量结果。Args: aggregate, acc。"""
    mapping: dict[str, float | None] = {
        "avg": acc.average(),
        "min": acc.num_min,
        "max": acc.num_max,
        "sum": acc.numeric_sum(),
        "count": float(acc.num_count),
    }
    return mapping[aggregate]


def grid_cell_row(
    source_id: uuid.UUID,
    point_code: str,
    bucket_start: datetime,
    aggs: Sequence[str],
    acc: BucketAccumulator,
) -> dict[str, object]:
    """将桶累加器转换为台账多口径聚合结果行。

    Args: source_id, point_code, bucket_start, aggs, acc。
    """
    row: dict[str, object] = {
        "source_id": source_id,
        "point_code": point_code,
        "bucket_start": bucket_start,
        "num_count": acc.num_count,
        "text_count": acc.text_count,
    }
    values: dict[str, object] = {
        "avg": acc.average(),
        "min": acc.num_min,
        "max": acc.num_max,
        "sum": acc.numeric_sum(),
        "count": acc.num_count,
        "first": acc.first_num,
        "last": acc.last_num,
        "delta": acc.last_num,
    }
    for agg in aggs:
        row[f"{agg}_value"] = values.get(agg)
        if agg == "first":
            row["first_text"] = acc.first_text
        elif agg == "last":
            row["last_text"] = acc.last_text
    return row


def resolve_previous_ends(
    ends: Mapping[PointIdentity, Mapping[datetime, float]],
    *,
    target_starts: frozenset[datetime],
    lookback_start: datetime,
    context_end: datetime,
    lookback_span: timedelta,
) -> list[dict[str, object]]:
    """按点位计算各目标桶在回看窗口内的有效前驱末值列表。

    Args: ends, target_starts, lookback_start, context_end, lookback_span。
    """
    ranked: list[tuple[datetime, str, str, uuid.UUID, float | None]] = []
    for (source_id, point_code), series in ends.items():
        source_text = str(source_id)
        ordered = sorted(
            (bucket_ts, value)
            for bucket_ts, value in series.items()
            if lookback_start <= bucket_ts <= context_end
        )
        prev_bucket: datetime | None = None
        prev_value: float | None = None
        for bucket_ts, value in ordered:
            if bucket_ts in target_starts:
                is_within = (
                    prev_bucket is not None
                    and prev_bucket >= bucket_ts - lookback_span
                )
                ranked.append(
                    (
                        bucket_ts,
                        source_text,
                        point_code,
                        source_id,
                        prev_value if is_within else None,
                    )
                )
            prev_bucket = bucket_ts
            prev_value = value
    ranked.sort(key=_leading_triple)
    return [
        {
            "bucket_start": bucket_ts,
            "source_id": source_id,
            "point_code": point_code,
            "value_num": value_num,
        }
        for bucket_ts, _source_text, point_code, source_id, value_num in ranked
    ]


def report_month_select(agg: str) -> str:
    """按报告聚合口径生成自然月下推查询的字段表达式。Args: agg。"""
    if agg == "delta":
        return "FIRST(value_num) AS first_num, LAST(value_num) AS last_num"
    num_expr = _REPORT_NUMERIC_AGG_SQL.get(agg)
    if num_expr is None:
        raise ValueError(f"不支持的报告聚合口径：{agg}")
    if agg == "first":
        return f"{num_expr} AS value_num, FIRST(value_text) AS value_text"
    if agg == "last":
        return f"{num_expr} AS value_num, LAST(value_text) AS value_text"
    return f"{num_expr} AS value_num"


def decode_month_tuple(
    row: RowTuple,
    target: PointTarget,
    bucket_ts: datetime,
    agg: str,
    *,
    offset: int,
) -> tuple[datetime, str, str, dict[str, object]]:
    """将自然月聚合结果元组解码为带排序键的报告标准归档行。

    Args: row, target, bucket_ts, agg, offset。
    """
    if agg == "delta":
        first_num = as_float(row[offset])
        last_num = as_float(row[offset + 1])
        value_num: float | int | None = (
            None
            if first_num is None or last_num is None
            else last_num - first_num
        )
        value_text: str | None = None
    elif agg == "count":
        value_num = as_int(row[offset])
        value_text = None
    else:
        value_num = as_float(row[offset])
        value_text = (
            as_text(row[offset + 1]) if agg in ("first", "last") else None
        )
    return (
        bucket_ts,
        target.source_id_text,
        target.point_code,
        {
            "bucket_ts": bucket_ts,
            "source_id": target.source_id,
            "point_code": target.point_code,
            "value_num": value_num,
            "value_text": value_text,
        },
    )


def report_bucket_row(
    source_id: uuid.UUID,
    point_code: str,
    bucket_ts: datetime,
    agg: str,
    acc: BucketAccumulator,
) -> dict[str, object]:
    """按报告聚合口径将桶累加器映射为标准归档输出行。

    Args: source_id, point_code, bucket_ts, agg, acc。
    """
    extractor = _REPORT_ACC_EXTRACTORS.get(agg)
    if extractor is None:
        raise ValueError(f"不支持的报告聚合口径：{agg}")
    value_num, value_text = extractor(acc)
    return {
        "bucket_ts": bucket_ts,
        "source_id": source_id,
        "point_code": point_code,
        "value_num": value_num,
        "value_text": value_text,
    }


def as_float(raw: object) -> float | None:
    """将非布尔数值转换为浮点数，其余返回空。Args: raw。"""
    if type(raw) is float:
        return raw
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return None
    return float(raw)


def as_int(raw: object) -> int:
    """将非布尔整数或数值转换为整型计数，空值返回零。Args: raw。"""
    if type(raw) is int:
        return raw
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return 0
    return int(raw)


def as_text(raw: object) -> str | None:
    """将文本字段收敛为字符串，空值返回空。Args: raw。"""
    return raw if isinstance(raw, str) else None


def _leading_triple(
    entry: tuple[datetime, str, str, object, object],
) -> tuple[datetime, str, str]:
    """提取带排序前置三元组条目的时间戳与点位标识键。Args: entry。"""
    return (entry[0], entry[1], entry[2])

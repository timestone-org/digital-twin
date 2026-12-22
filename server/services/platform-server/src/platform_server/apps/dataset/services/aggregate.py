"""提供点位历史按台账周期分桶聚合与跨桶增量计算的只读查询能力。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from types import MappingProxyType
from typing import Protocol

from lib.utils.timeutils import to_utc
from platform_server.apps.collect.services import StructuredHistoryReader
from platform_server.apps.dataset.services.bucket_grid import BucketGrid
from platform_server.apps.dataset.services.buckets import (
    build_bucket_expression,
)
from timeseries import HISTORY_SCHEMA, HISTORY_TABLE

TABLE = f"{HISTORY_SCHEMA}.{HISTORY_TABLE}"  # 点位历史完整表名

type CellValue = float | int | str | None

AGG_COUNT = "count"  # 数值计数聚合标识
AGG_DELTA = "delta"  # 跨桶增量聚合标识

AGGREGATE_SQL: Mapping[str, str] = MappingProxyType(  # 各档聚合 SQL 表达式
    {
        "avg": "avg(value_num)",
        "min": "min(value_num)",
        "max": "max(value_num)",
        "sum": "sum(value_num)",
        AGG_COUNT: "count(value_num)",
        "first": "first(value_num, ts) FILTER (WHERE value_num IS NOT NULL)",
        "last": "last(value_num, ts) FILTER (WHERE value_num IS NOT NULL)",
        AGG_DELTA: "last(value_num, ts) FILTER (WHERE value_num IS NOT NULL)",
    }
)
# 文本值回退聚合 SQL 表达式
TEXT_FALLBACK_SQL: Mapping[str, str] = MappingProxyType(
    {
        "first": "first(value_text, ts) FILTER (WHERE value_text IS NOT NULL)",
        "last": "last(value_text, ts) FILTER (WHERE value_text IS NOT NULL)",
    }
)

NUM_COUNT = "num_count"  # 数值样本计数字段
TEXT_COUNT = "text_count"  # 文本样本计数字段

_LOOKBACK_FACTOR = 24  # 增量回看窗口倍率
_LOOKBACK_FLOOR = timedelta(hours=6)  # 增量回看窗口下界
_LOOKBACK_CEILING = timedelta(days=2)  # 增量回看窗口上界


class UnknownAggregate(ValueError):
    """表示列配置中出现不受支持的聚合口径。"""


class HistoryReader(Protocol):
    """定义点位历史只读查询协议。"""

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """执行只读查询并返回全部结果行。

        Args: sql, params。
        """
        ...


@dataclass(frozen=True)
class PointColumn:
    """描述参与聚合的点位列及其聚合口径。"""

    key: str
    node_key: str
    agg: str
    source_id: uuid.UUID
    point_code: str


@dataclass(frozen=True)
class BucketWindow:
    """描述单次聚合的目标桶序列与时区范围。"""

    starts: tuple[datetime, ...]
    interval: timedelta
    timezone: str

    @property
    def range_start(self) -> datetime:
        """获取窗口内全部桶样本的最早起点。"""
        return self.grid.bounds(self.starts)[0]

    @property
    def range_end(self) -> datetime:
        """获取窗口内全部桶样本的右开上界。"""
        return self.grid.bounds(self.starts)[1]

    @property
    def grid(self) -> BucketGrid:
        """获取窗口对应的桶网格对象。"""
        return BucketGrid(self.interval, self.timezone)


@dataclass(frozen=True)
class Cell:
    """表示单个时间桶的聚合结果与有效样本数。"""

    value: CellValue
    samples: int


def required_aggs(columns: Sequence[PointColumn]) -> tuple[str, ...]:
    """校验并提取点位列所需的去重排序聚合口径集合。

    Args: columns。
    """
    unknown = sorted({c.agg for c in columns} - set(AGGREGATE_SQL))
    if unknown:
        raise UnknownAggregate(f"未知的聚合口径：{'、'.join(unknown)}")
    return tuple(sorted({column.agg for column in columns}))


def lookback_span(interval: timedelta) -> timedelta:
    """计算增量聚合向前查找前驱桶的时间跨度。

    Args: interval。
    """
    return min(
        max(interval * _LOOKBACK_FACTOR, _LOOKBACK_FLOOR), _LOOKBACK_CEILING
    )


def build_bucket_query(
    columns: Sequence[PointColumn],
    *,
    aggs: Sequence[str],
    window: BucketWindow,
) -> tuple[str, dict[str, object]]:
    """构造指定点位与时间桶窗口的分桶聚合查询。

    Args: columns, aggs, window。
    """
    params = _window_params(columns, window)
    predicate = str(params.pop("predicate"))
    params["bucket_width"] = window.interval
    params["bucket_timezone"] = window.timezone
    params["row_limit"] = len(window.starts) * len(_points_of(columns))
    bucket = build_bucket_expression()
    sql = (
        f"SELECT source_id, point_code, {bucket} AS bucket_start,"  # noqa: S608
        f" {_select_list(aggs)}"
        f" FROM {TABLE}"
        f" WHERE {predicate} AND ts >= :range_start AND ts < :range_end"
        f" AND ({bucket}) = ANY(CAST(:bucket_starts AS timestamptz[]))"
        " GROUP BY source_id, point_code, bucket_start"
        " ORDER BY bucket_start ASC, source_id ASC, point_code ASC"
        " LIMIT :row_limit"
    )
    return sql, params


def build_previous_end_query(
    columns: Sequence[PointColumn], *, window: BucketWindow
) -> tuple[str, dict[str, object]]:
    """构造各目标桶前驱非空桶末值的查询。

    Args: columns, window。
    """
    predicate, params = _point_predicate(_points_of(columns))
    merged: dict[str, object] = dict(params)
    span = lookback_span(window.interval)
    lower = window.starts[0] - span
    selected = window.grid.selection(lower, window.starts[-1])
    merged["range_start"], merged["range_end"] = window.grid.selection_bounds(
        selected
    )
    merged.update(
        bucket_width=window.interval,
        bucket_timezone=window.timezone,
        bucket_starts=list(window.starts),
        lookback_start=lower,
        lookback_span=span,
        context_end=window.starts[-1],
    )
    bucket = build_bucket_expression()
    sql = (
        "WITH ends AS (SELECT source_id, point_code,"  # noqa: S608
        f" {bucket} AS bucket_start, last(value_num, ts) AS value_num"
        f" FROM {TABLE} WHERE {predicate}"
        " AND ts >= :range_start AND ts < :range_end"
        f" AND ({bucket}) >= :lookback_start AND ({bucket}) <= :context_end"
        " AND value_num IS NOT NULL"
        " GROUP BY source_id, point_code, bucket_start), predecessors AS ("
        " SELECT bucket_start, source_id, point_code,"
        " lag(bucket_start) OVER ordered AS previous_bucket,"
        " lag(value_num) OVER ordered AS value_num FROM ends"
        " WINDOW ordered AS (PARTITION BY source_id, point_code"
        " ORDER BY bucket_start))"
        " SELECT bucket_start, source_id, point_code, CASE WHEN"
        " previous_bucket >= ((bucket_start AT TIME ZONE 'UTC')"
        " - CAST(:lookback_span AS interval)) AT TIME ZONE 'UTC'"
        " THEN value_num END AS value_num FROM predecessors"
        " WHERE bucket_start = ANY(CAST(:bucket_starts AS timestamptz[]))"
    )
    return sql, merged


async def aggregate_cells(
    reader: HistoryReader,
    *,
    columns: Sequence[PointColumn],
    window: BucketWindow,
) -> dict[datetime, dict[str, Cell]]:
    """计算指定点位列在目标桶窗口内的全部非空聚合单元。

    Args: reader, columns, window。
    """
    if not columns:
        return {}
    aggs = required_aggs(columns)
    if isinstance(reader, StructuredHistoryReader):
        rows = await reader.aggregate_grid_cells(
            points=_points_of(columns),
            aggs=aggs,
            starts=window.starts,
            interval=window.interval,
            timezone=window.timezone,
            range_start=window.range_start,
            range_end=window.range_end,
        )
    else:
        rows = await reader.fetch_all(
            *build_bucket_query(columns, aggs=aggs, window=window)
        )
    grouped = _group_by_point(rows, columns)
    seeds = (
        await _previous_ends(reader, columns, window)
        if AGG_DELTA in aggs
        else {}
    )
    cells: dict[datetime, dict[str, Cell]] = {}
    for column in columns:
        series = grouped.get(column.node_key, [])
        found = _column_cells(column, series, seeds.get(column.node_key, {}))
        for bucket, cell in found.items():
            cells.setdefault(bucket, {})[column.key] = cell
    return cells


def _select_list(aggs: Sequence[str]) -> str:
    """按聚合口径列表生成查询字段表达式。

    Args: aggs。
    """
    parts = [
        f"count(value_num) AS {NUM_COUNT}",
        f"count(value_text) AS {TEXT_COUNT}",
    ]
    parts.extend(f"{AGGREGATE_SQL[agg]} AS {agg}_value" for agg in aggs)
    parts.extend(
        f"{TEXT_FALLBACK_SQL[agg]} AS {agg}_text"
        for agg in aggs
        if agg in TEXT_FALLBACK_SQL
    )
    return ", ".join(parts)


def _points_of(
    columns: Sequence[PointColumn],
) -> tuple[tuple[uuid.UUID, str], ...]:
    """提取点位列涉及的去重且稳定排序的点位标识。

    Args: columns。
    """
    return tuple(
        sorted(
            {(column.source_id, column.point_code) for column in columns},
            key=lambda point: (str(point[0]), point[1]),
        )
    )


def _point_predicate(
    points: Sequence[tuple[uuid.UUID, str]],
) -> tuple[str, dict[str, str]]:
    """构造点位集合过滤条件与对应的参数映射。

    Args: points。
    """
    clauses: list[str] = []
    params: dict[str, str] = {}
    for position, (source_id, point_code) in enumerate(points):
        source_name = f"source_{position}"
        code_name = f"code_{position}"
        clauses.append(f"(CAST(:{source_name} AS uuid), :{code_name})")
        params[source_name] = str(source_id)
        params[code_name] = point_code
    return f"(source_id, point_code) IN ({', '.join(clauses)})", params


def _window_params(
    columns: Sequence[PointColumn], window: BucketWindow
) -> dict[str, object]:
    """汇总查询所需的点位谓词与时间窗口参数。

    Args: columns, window。
    """
    predicate, params = _point_predicate(_points_of(columns))
    merged: dict[str, object] = dict(params)
    merged["predicate"] = predicate
    merged["range_start"] = window.range_start
    merged["range_end"] = window.range_end
    merged["bucket_starts"] = list(window.starts)
    return merged


async def _previous_ends(
    reader: HistoryReader,
    columns: Sequence[PointColumn],
    window: BucketWindow,
) -> dict[str, dict[datetime, float]]:
    """查询各点位目标桶对应的前驱非空桶末值。

    Args: reader, columns, window。
    """
    if isinstance(reader, StructuredHistoryReader):
        span = lookback_span(window.interval)
        lower = window.starts[0] - span
        selected = window.grid.selection(lower, window.starts[-1])
        range_start, range_end = window.grid.selection_bounds(selected)
        rows = await reader.read_previous_bucket_ends(
            points=_points_of(columns),
            starts=window.starts,
            interval=window.interval,
            timezone=window.timezone,
            lookback_span=span,
            range_start=range_start,
            range_end=range_end,
        )
    else:
        rows = await reader.fetch_all(
            *build_previous_end_query(columns, window=window)
        )
    index = _point_index(columns)
    found: dict[str, dict[datetime, float]] = {}
    for row in rows:
        node_key = index.get(_row_point(row))
        value = _as_number(row.get("value_num"))
        bucket = row.get("bucket_start")
        if (
            node_key is not None
            and value is not None
            and isinstance(bucket, datetime)
        ):
            found.setdefault(node_key, {})[to_utc(bucket)] = float(value)
    return found


def _point_index(columns: Sequence[PointColumn]) -> dict[tuple[str, str], str]:
    """构建点位二元组到节点键的反查映射。

    Args: columns。
    """
    return {
        (str(column.source_id), column.point_code): column.node_key
        for column in columns
    }


def _row_point(row: Mapping[str, object]) -> tuple[str, str]:
    """提取结果行所属的点位标识。

    Args: row。
    """
    return str(row.get("source_id")), str(row.get("point_code"))


def _group_by_point(
    rows: Sequence[Mapping[str, object]], columns: Sequence[PointColumn]
) -> dict[str, list[tuple[datetime, Mapping[str, object]]]]:
    """按点位对聚合结果行进行分组。

    Args: rows, columns。
    """
    index = _point_index(columns)
    grouped: dict[str, list[tuple[datetime, Mapping[str, object]]]] = {}
    for row in rows:
        node_key = index.get(_row_point(row))
        bucket = row.get("bucket_start")
        if node_key is None or not isinstance(bucket, datetime):
            continue
        grouped.setdefault(node_key, []).append((to_utc(bucket), row))
    return grouped


def _column_cells(
    column: PointColumn,
    series: Sequence[tuple[datetime, Mapping[str, object]]],
    seeds: Mapping[datetime, float],
) -> dict[datetime, Cell]:
    """计算单列在目标桶序列上的全部单元值。

    Args: column, series, seeds。
    """
    if column.agg == AGG_DELTA:
        return _delta_cells(series, seeds)
    return {bucket: _plain_cell(column.agg, row) for bucket, row in series}


def _plain_cell(agg: str, row: Mapping[str, object]) -> Cell:
    """提取非增量聚合口径在单个桶上的单元值。

    Args: agg, row。
    """
    samples = _as_count(row.get(NUM_COUNT))
    if agg == AGG_COUNT:
        return Cell(value=samples or None, samples=samples)
    value = _as_number(row.get(f"{agg}_value"))
    if value is not None:
        return Cell(value=value, samples=samples)
    if agg not in TEXT_FALLBACK_SQL:
        return Cell(value=None, samples=samples)
    text = _as_text(row.get(f"{agg}_text"))
    if text is not None:
        return Cell(value=text, samples=_as_count(row.get(TEXT_COUNT)))
    return Cell(value=None, samples=samples)


def _delta_cells(
    series: Sequence[tuple[datetime, Mapping[str, object]]],
    seeds: Mapping[datetime, float],
) -> dict[datetime, Cell]:
    """基于前驱末值计算增量聚合单元序列。

    Args: series, seeds。
    """
    found: dict[datetime, Cell] = {}
    for bucket, row in series:
        samples = _as_count(row.get(NUM_COUNT))
        end = _as_number(row.get(f"{AGG_DELTA}_value"))
        if end is None:
            found[bucket] = Cell(value=None, samples=samples)
            continue
        found[bucket] = Cell(
            value=_increment(seeds.get(bucket), end), samples=samples
        )
    return found


def _increment(previous: float | None, end: float) -> float | None:
    """计算单桶非负增量值，缺失或回退时返回空值。

    Args: previous, end。
    """
    if previous is None:
        return None
    step = end - previous
    return None if step < 0 else step


def _as_number(raw: object) -> float | int | None:
    """将原始字段收窄为非布尔数值。

    Args: raw。
    """
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return None
    return raw


def _as_text(raw: object) -> str | None:
    """将原始字段收窄为文本值。

    Args: raw。
    """
    return raw if isinstance(raw, str) else None


def _as_count(raw: object) -> int:
    """将原始计数字段收窄为整数。

    Args: raw。
    """
    if isinstance(raw, bool) or not isinstance(raw, int):
        return 0
    return raw

"""归档宽表跨 schema 只读查询构造与执行（ADR-0001、ADR-0003）。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Protocol

from timeseries import HISTORY_SCHEMA, HISTORY_TABLE

TABLE = f"{HISTORY_SCHEMA}.{HISTORY_TABLE}"  # 归档宽表限定表名

# 归档查询返回列名
_SELECT_COLUMNS = "source_id, point_code, ts, value_num, value_text, quality"
_ORDER = "ts ASC, source_id ASC, point_code ASC"  # 归档查询默认排序
_CURSOR_CLAUSE = (  # 键集翻页锚点条件
    "(ts, source_id, point_code)"
    " > (:after_ts, CAST(:after_source_id AS uuid), :after_point_code)"
)


class HistorySource(Protocol):
    """归档库的只读查询接口。"""

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """执行只读查询并返回记录列表。Args: sql, params。"""
        ...


@dataclass(frozen=True)
class PointRef:
    """点位在归档表中的复合身份。"""

    source_id: uuid.UUID
    point_code: str


@dataclass(frozen=True)
class HistoryWindow:
    """单次历史查询的有界时间窗口与条数上限。"""

    points: tuple[PointRef, ...]
    range_start: datetime
    range_end: datetime
    row_limit: int


@dataclass(frozen=True)
class HistoryCursor:
    """键集翻页锚点。"""

    ts: datetime
    source_id: str
    point_code: str


def _point_predicate(points: Sequence[PointRef]) -> tuple[str, dict[str, str]]:
    """生成点位集合筛选条件与绑定参数。

    Args: points。
    """
    clauses: list[str] = []
    params: dict[str, str] = {}
    for position, point in enumerate(points):
        source_name = f"source_{position}"
        code_name = f"code_{position}"
        clauses.append(f"(CAST(:{source_name} AS uuid), :{code_name})")
        params[source_name] = str(point.source_id)
        params[code_name] = point.point_code
    joined = ", ".join(clauses)
    return f"(source_id, point_code) IN ({joined})", params


def _window_params(window: HistoryWindow) -> dict[str, object]:
    """汇总历史查询窗口的筛选条件与绑定参数。Args: window。"""
    predicate, params = _point_predicate(window.points)
    merged: dict[str, object] = dict(params)
    merged["range_start"] = window.range_start
    merged["range_end"] = window.range_end
    merged["row_limit"] = window.row_limit
    merged["predicate"] = predicate
    return merged


def build_range_query(
    window: HistoryWindow, cursor: HistoryCursor | None
) -> tuple[str, dict[str, object]]:
    """构造单页历史读数查询与绑定参数。

    Args: window, cursor。
    """
    params = _window_params(window)
    predicate = str(params.pop("predicate"))
    conditions = [predicate, "ts >= :range_start", "ts < :range_end"]
    if cursor is not None:
        conditions.append(_CURSOR_CLAUSE)
        params["after_ts"] = cursor.ts
        params["after_source_id"] = cursor.source_id
        params["after_point_code"] = cursor.point_code
    where = " AND ".join(conditions)
    sql = (
        f"SELECT {_SELECT_COLUMNS} FROM {TABLE}"  # noqa: S608
        f" WHERE {where} ORDER BY {_ORDER} LIMIT :row_limit"
    )
    return sql, params


async def latest_row(
    source: HistorySource, point: PointRef
) -> dict[str, object] | None:
    """查询单个点位最近的归档记录。Args: source, point。"""
    rows = await source.fetch_all(
        f"SELECT {_SELECT_COLUMNS} FROM {TABLE}"  # noqa: S608 - 固定的归档列和表
        " WHERE source_id = CAST(:source_id AS uuid)"
        " AND point_code = :point_code"
        " ORDER BY ts DESC LIMIT 1",
        {"source_id": point.source_id, "point_code": point.point_code},
    )
    return rows[0] if rows else None


def build_aggregate_query(
    window: HistoryWindow,
    *,
    aggregate_sql: str,
    interval: timedelta,
    timezone: str,
) -> tuple[str, dict[str, object]]:
    """构造分桶聚合查询与绑定参数。

    Args: window, aggregate_sql, interval, timezone。
    """
    params = _window_params(window)
    predicate = str(params.pop("predicate"))
    params["bucket_width"] = interval
    params["bucket_timezone"] = timezone
    bucket = (
        "time_bucket(CAST(:bucket_width AS interval), ts,"
        " timezone => :bucket_timezone)"
    )
    sql = (
        f"SELECT source_id, point_code, {bucket} AS bucket_start,"  # noqa: S608
        f" {aggregate_sql} AS bucket_value,"
        " count(value_num) AS sample_count"
        f" FROM {TABLE}"
        f" WHERE {predicate} AND ts >= :range_start AND ts < :range_end"
        " GROUP BY source_id, point_code, bucket_start"
        " ORDER BY bucket_start ASC, source_id ASC, point_code ASC"
        " LIMIT :row_limit"
    )
    return sql, params

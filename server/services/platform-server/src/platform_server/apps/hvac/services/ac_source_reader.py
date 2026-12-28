"""外部只读数据源适配层，提供对象发现、元数据查询与时序读取能力。

外部口径见 docs/AC_DATA_DESIGN.md §2，直读决策见 docs/adr/0006。
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from zoneinfo import ZoneInfo

from lib.db import quote_identifier
from lib.errors import DependencyUnavailable
from platform_server.apps.hvac.datasets import SOURCE_TIME_COLUMN
from platform_server.apps.hvac.errors import (
    SourceObjectShapeMismatch,
    SourceUnavailable,
)
from platform_server.apps.hvac.schemas import TimeWindow

BUCKET_ORIGIN = "2000-01-01"  # 聚合桶时间原点
BUCKET_TIME_COLUMN = "bucket_ts"  # 聚合结果桶起点列名
_UNAVAILABLE = "外部数据源暂时不可用，请稍后重试"  # 外部数据源不可用提示

_SHAPED_OBJECTS_SQL = (  # 查询列形状齐备的数据对象
    "SELECT TABLE_NAME AS object_name"
    " FROM INFORMATION_SCHEMA.COLUMNS"
    " WHERE COLUMN_NAME IN ({placeholders})"
    " GROUP BY TABLE_NAME"
    " HAVING COUNT(DISTINCT COLUMN_NAME) = :required_count"
    " ORDER BY TABLE_NAME ASC"
)
_CAPTIONS_SQL = "SELECT device_id, Caption FROM [KTInfo]"  # 查询厂商设备名称
_EXTENT_START = "range_start"  # 数据时间跨度起点列名
_EXTENT_END = "range_end"  # 数据时间跨度终点列名


class SqlSource(Protocol):
    """只读 SQL 数据源的最小读取协议。"""

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """执行只读查询并返回全部结果行。Args: sql, params。"""
        ...

    async def describe_columns(
        self, object_names: Sequence[str]
    ) -> dict[str, dict[str, str]]:
        """查询指定对象的列元数据。Args: object_names。"""
        ...


@dataclass(frozen=True)
class SourceRow:
    """外部数据源返回的带 UTC 时间戳的测点数据行。"""

    ts: datetime
    values: dict[str, object]


def to_source_time(moment: datetime, zone: ZoneInfo) -> datetime:
    """将 UTC 时刻转换为源时区本地时刻。Args: moment, zone。"""
    return moment.astimezone(zone).replace(tzinfo=None)


def to_utc(naive: datetime, zone: ZoneInfo) -> datetime:
    """将源时区本地时刻转换为 UTC 时刻。Args: naive, zone。"""
    return naive.replace(tzinfo=zone).astimezone(UTC)


def build_samples_sql(
    source_object: str,
    columns: Sequence[str],
    *,
    is_end_inclusive: bool = False,
) -> str:
    """构建按时间升序逐行读取样本的查询语句。

    Args: source_object, columns, is_end_inclusive。
    """
    time_column = quote_identifier(SOURCE_TIME_COLUMN)
    selected = ", ".join(quote_identifier(name) for name in columns)
    upper = "<=" if is_end_inclusive else "<"
    return (
        f"SELECT TOP (:row_limit) {time_column}, {selected}"  # noqa: S608
        f" FROM {quote_identifier(source_object)}"
        f" WHERE {time_column} >= :anchor AND {time_column} {upper} :range_end"
        f" ORDER BY {time_column} ASC"
    )


def build_series_sql(source_object: str, columns: Sequence[str]) -> str:
    """构建按分钟桶聚合平均值的查询语句。Args: source_object, columns。"""
    time_column = quote_identifier(SOURCE_TIME_COLUMN)
    bucket = (
        f"DATEDIFF(minute, '{BUCKET_ORIGIN}', {time_column}) / :bucket_minutes"
    )
    averages = ", ".join(
        f"AVG({quote_identifier(name)}) AS {quote_identifier(name)}"
        for name in columns
    )
    return (
        f"SELECT DATEADD(minute, ({bucket}) * :bucket_minutes,"  # noqa: S608
        f" '{BUCKET_ORIGIN}') AS {BUCKET_TIME_COLUMN}, {averages}"
        f" FROM {quote_identifier(source_object)}"
        f" WHERE {time_column} >= :range_start AND {time_column} < :range_end"
        f" GROUP BY {bucket}"
        f" ORDER BY {BUCKET_TIME_COLUMN} ASC"
    )


def build_extent_sql(source_object: str) -> str:
    """构建查询对象时间跨度起止点的语句。Args: source_object。"""
    time_column = quote_identifier(SOURCE_TIME_COLUMN)
    return (
        f"SELECT MIN({time_column}) AS {_EXTENT_START},"  # noqa: S608
        f" MAX({time_column}) AS {_EXTENT_END}"
        f" FROM {quote_identifier(source_object)}"
    )


@dataclass(frozen=True)
class SourceExtent:
    """数据对象可用数据的 UTC 时间跨度。"""

    start: datetime
    end: datetime


DEFAULT_LIVE_LOOKBACK_MINUTES = 15  # 默认实时读数回看窗口（分钟）


class AcSourceReader:
    """外部空调只读数据源读取器。"""

    def __init__(
        self,
        *,
        source: SqlSource,
        timezone: str,
        live_lookback_minutes: int = DEFAULT_LIVE_LOOKBACK_MINUTES,
    ) -> None:
        """初始化只读数据源读取器。

        Args: source, timezone, live_lookback_minutes。
        """
        if live_lookback_minutes < 1:
            raise ValueError("实时回看窗口必须为正整数")
        self._source = source
        self._zone = ZoneInfo(timezone)
        self._live_lookback_minutes = live_lookback_minutes

    @property
    def timezone(self) -> str:
        """返回数据源配置的时区名称。"""
        return self._zone.key

    @property
    def live_lookback_minutes(self) -> int:
        """返回实时读数回看窗口分钟数。"""
        return self._live_lookback_minutes

    async def list_bindable_objects(
        self, required_columns: Sequence[str]
    ) -> list[str]:
        """列出包含全部所需列的可绑定对象名。Args: required_columns。"""
        params: dict[str, object] = {
            f"column_{position}": name
            for position, name in enumerate(required_columns)
        }
        placeholders = ", ".join(f":{key}" for key in params)
        params["required_count"] = len(set(required_columns))
        rows = await self._query(
            _SHAPED_OBJECTS_SQL.format(placeholders=placeholders), params
        )
        return [str(_case_insensitive_map(row)["object_name"]) for row in rows]

    async def list_captions(self) -> dict[str, str]:
        """读取厂商设备台账中按设备号索引的名称映射。"""
        if not await self.describe("KTInfo"):
            return {}
        rows = await self._query(_CAPTIONS_SQL, {})
        captions: dict[str, str] = {}
        for row in rows:
            lowered = _case_insensitive_map(row)
            device_id = lowered.get("device_id")
            caption = lowered.get("caption")
            if device_id is not None and caption is not None:
                captions[str(device_id).strip()] = str(caption).strip()
        return captions

    async def describe(self, source_object: str) -> dict[str, str]:
        """查询指定对象的列名与数据类型映射。Args: source_object。"""
        described = await self.describe_many([source_object])
        return described.get(source_object.lower(), {})

    async def describe_many(
        self, source_objects: Sequence[str]
    ) -> dict[str, dict[str, str]]:
        """批量查询去重对象的列名与数据类型映射。Args: source_objects。"""
        unique: dict[str, str] = {}
        for name in source_objects:
            unique.setdefault(name.lower(), name)
        if not unique:
            return {}
        try:
            found = await self._source.describe_columns(list(unique.values()))
        except DependencyUnavailable as error:
            raise SourceUnavailable(_UNAVAILABLE) from error
        lowered = {name.lower(): columns for name, columns in found.items()}
        return {key: lowered.get(key, {}) for key in unique}

    async def fetch_extent(self, source_object: str) -> SourceExtent | None:
        """读取数据对象的时间跨度。Args: source_object。"""
        rows = await self._query(build_extent_sql(source_object), {})
        if not rows:
            return None
        return self._to_extent(rows[0])

    def _to_extent(self, row: Mapping[str, object]) -> SourceExtent | None:
        """将查询结果行解析为时间跨度。Args: row。"""
        lowered = _case_insensitive_map(row)
        start = lowered.get(_EXTENT_START.lower())
        end = lowered.get(_EXTENT_END.lower())
        if not isinstance(start, datetime) or not isinstance(end, datetime):
            return None
        return SourceExtent(
            start=to_utc(start, self._zone), end=to_utc(end, self._zone)
        )

    async def fetch_samples(
        self,
        *,
        source_object: str,
        columns: Sequence[str],
        window: TimeWindow,
        row_limit: int,
    ) -> list[SourceRow]:
        """读取指定区间内的原始样本行。

        Args: source_object, columns, window, row_limit。
        """
        return await self._sample_rows(
            build_samples_sql(source_object, columns),
            columns,
            window,
            row_limit,
        )

    async def before_startups(
        self,
        source_object: str,
        moments: Sequence[datetime],
        columns: Sequence[str],
    ) -> dict[datetime, SourceRow]:
        """读取各开机时刻前一分钟内的最新样本行。

        Args: source_object, moments, columns。
        """
        result: dict[datetime, SourceRow] = {}
        selected = ", ".join(quote_identifier(col) for col in columns)
        ct = quote_identifier(SOURCE_TIME_COLUMN)
        table = quote_identifier(source_object)
        for offset in range(0, len(moments), 256):
            batch = moments[offset : offset + 256]
            params = {
                f"t{i}": to_source_time(ts, self._zone)
                for i, ts in enumerate(batch)
            }
            slots = ", ".join(f"(CAST(:{key} AS datetime2))" for key in params)
            sql = (
                f"SELECT events.started_at, samples.* FROM (VALUES {slots}) "  # noqa: S608
                "AS events(started_at) CROSS APPLY "
                f"(SELECT TOP (1) {ct}, {selected} "
                f"FROM {table} WHERE {ct} >= "
                "DATEADD(minute, -1, events.started_at) "
                f"AND {ct} < events.started_at ORDER BY {ct} DESC) AS samples"
            )
            for row in await self._query(sql, params):
                at = _case_insensitive_map(row).get("started_at")
                if not isinstance(at, datetime):
                    raise SourceObjectShapeMismatch("开机时刻不是时间类型")
                result[to_utc(at, self._zone)] = self._to_row(
                    row, SOURCE_TIME_COLUMN, columns
                )
        return result

    async def startup_history(
        self,
        source_object: str,
        moments: Sequence[datetime],
        columns: Sequence[str],
    ) -> dict[datetime, list[SourceRow]]:
        """读取各开机时刻前半小时内的历史样本行。

        Args: source_object, moments, columns。
        """
        if not moments:
            return {}
        ct = quote_identifier(SOURCE_TIME_COLUMN)
        selected = ", ".join(quote_identifier(col) for col in columns)
        params = {
            f"t{i}": to_source_time(at, self._zone)
            for i, at in enumerate(moments)
        }
        slots = ", ".join(f"(CAST(:{key} AS datetime2))" for key in params)
        table = quote_identifier(source_object)
        sql = (
            f"SELECT events.started_at, {ct}, {selected} FROM (VALUES {slots}) "  # noqa: S608
            f"AS events(started_at) JOIN {table} ON {ct} >= "
            "DATEADD(minute, -30, events.started_at) "
            f"AND {ct} < events.started_at"
        )
        result: dict[datetime, list[SourceRow]] = {}
        for row in await self._query(sql, params):
            at = _case_insensitive_map(row).get("started_at")
            if not isinstance(at, datetime):
                raise SourceObjectShapeMismatch("开机时刻不是时间类型")
            result.setdefault(to_utc(at, self._zone), []).append(
                self._to_row(row, SOURCE_TIME_COLUMN, columns)
            )
        return result

    async def fetch_samples_through(
        self,
        *,
        source_object: str,
        columns: Sequence[str],
        window: TimeWindow,
        row_limit: int,
    ) -> list[SourceRow]:
        """读取两端均包含的区间样本行。

        Args: source_object, columns, window, row_limit。
        """
        sql = build_samples_sql(source_object, columns, is_end_inclusive=True)
        return await self._sample_rows(sql, columns, window, row_limit)

    async def _sample_rows(
        self,
        sql: str,
        columns: Sequence[str],
        window: TimeWindow,
        row_limit: int,
    ) -> list[SourceRow]:
        """按指定查询语句读取样本行。Args: sql, columns, window, row_limit。"""
        rows = await self._query(
            sql,
            {
                "row_limit": row_limit,
                "anchor": to_source_time(window.start, self._zone),
                "range_end": to_source_time(window.end, self._zone),
            },
        )
        return [self._to_row(row, SOURCE_TIME_COLUMN, columns) for row in rows]

    async def fetch_buckets(
        self,
        *,
        source_object: str,
        columns: Sequence[str],
        window: TimeWindow,
        bucket_minutes: int,
    ) -> list[SourceRow]:
        """读取指定区间内按分钟桶聚合的数据行。

        Args: source_object, columns, window, bucket_minutes。
        """
        rows = await self._query(
            build_series_sql(source_object, columns),
            {
                "bucket_minutes": bucket_minutes,
                "range_start": to_source_time(window.start, self._zone),
                "range_end": to_source_time(window.end, self._zone),
            },
        )
        return [self._to_row(row, BUCKET_TIME_COLUMN, columns) for row in rows]

    def _to_row(
        self,
        row: Mapping[str, object],
        time_column: str,
        columns: Sequence[str],
    ) -> SourceRow:
        """将查询结果行转换为测点数据行。Args: row, time_column, columns。"""
        lowered = _case_insensitive_map(row)
        moment = lowered.get(time_column.lower())
        if not isinstance(moment, datetime):
            raise SourceObjectShapeMismatch("数据源对象的时间列不是时间类型")
        return SourceRow(
            ts=to_utc(moment, self._zone),
            values={name: lowered.get(name.lower()) for name in columns},
        )

    async def _query(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """执行只读查询并转换依赖异常。Args: sql, params。"""
        try:
            return await self._source.fetch_all(sql, params)
        except DependencyUnavailable as error:
            raise SourceUnavailable(_UNAVAILABLE) from error


def _case_insensitive_map(row: Mapping[str, object]) -> dict[str, object]:
    """将结果行的列名统一转换为小写键。Args: row。"""
    return {key.lower(): value for key, value in row.items()}

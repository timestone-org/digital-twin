"""外部只读库的适配层：SQL 形状、时区换算与驱动异常收敛只在这里发生。

外部既成事实（视图的列形状、CT 的时区口径、厂商台账的尾随回车符）见
docs/AC_DATA_DESIGN.md §2，直读而不落地的理由见 docs/adr/0006。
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

# 聚合桶的原点，与 DATEDIFF 的基准同一个字面量
BUCKET_ORIGIN = "2000-01-01"
# 聚合结果里桶起点的列名
BUCKET_TIME_COLUMN = "bucket_ts"
# 对外只说不可用，不外泄外库的地址、库名与 SQL
_UNAVAILABLE = "外部数据源暂时不可用，请稍后重试"

_SHAPED_OBJECTS_SQL = (
    "SELECT TABLE_NAME AS object_name"
    " FROM INFORMATION_SCHEMA.COLUMNS"
    " WHERE COLUMN_NAME IN ({placeholders})"
    " GROUP BY TABLE_NAME"
    " HAVING COUNT(DISTINCT COLUMN_NAME) = :required_count"
    " ORDER BY TABLE_NAME ASC"
)
# 厂商自己的空调台账，只用来给下拉框补一个能认出位置的名字
_CAPTIONS_SQL = "SELECT device_id, Caption FROM [KTInfo]"
# 取数时间跨度的两端。⚠ 基表的聚簇主键就是这一列，故两端都是索引定位，
# 不是全扫描——真去 COUNT 才是 190 万行
_EXTENT_START = "range_start"
_EXTENT_END = "range_end"


class SqlSource(Protocol):
    """只读 SQL 源的最小读取面。真实实现是 `lib.db.ReadOnlySqlSource`。"""

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]: ...

    async def describe_columns(
        self, object_names: Sequence[str]
    ) -> dict[str, dict[str, str]]: ...


@dataclass(frozen=True)
class SourceRow:
    """外库回来的一行：时刻已换算成 UTC，测点值原样带着（含 None）。"""

    ts: datetime
    values: dict[str, object]


def to_source_time(moment: datetime, zone: ZoneInfo) -> datetime:
    """UTC 时刻 → 外库那边的 naive 当地时。

    Args: moment, zone。
    """
    return moment.astimezone(zone).replace(tzinfo=None)


def to_utc(naive: datetime, zone: ZoneInfo) -> datetime:
    """外库的 naive 当地时 → UTC 时刻。

    ⚠ 前提是源时区没有夏令时（Asia/Shanghai 自 1991 年起没有），故不存在
    一个本地时刻对应两个 UTC 时刻的情况。换成有夏令时的时区要补歧义处理。
    Args: naive, zone。
    """
    return naive.replace(tzinfo=zone).astimezone(UTC)


def build_samples_sql(
    source_object: str,
    columns: Sequence[str],
    *,
    is_end_inclusive: bool = False,
) -> str:
    """逐行取数的 SQL。

    ⚠ 这里确实在拼 SQL：标识符不能参数化。安全靠三条——对象名与列名全部过
    `quote_identifier` 的白名单加方括号引用，列名只来自代码里的目录常量，
    而所有**取值**一律绑定参数。
    ⚠ 禁用 OFFSET：实测 OFFSET 400000 是 594 ms，游标式是 5 ms。
    Args: source_object, columns。
    """
    time_column = quote_identifier(SOURCE_TIME_COLUMN)
    selected = ", ".join(quote_identifier(name) for name in columns)
    upper = "<=" if is_end_inclusive else "<"
    return (
        # 理由：两道防线——对象名与列名全部经 quote_identifier 的白名单
        # 校验并方括号引用（对象名入库前另经同一条正则），且所有取值
        # 一律走绑定参数，没有任何外部输入以字面量进入这段 SQL
        f"SELECT TOP (:row_limit) {time_column}, {selected}"  # noqa: S608
        f" FROM {quote_identifier(source_object)}"
        f" WHERE {time_column} >= :anchor AND {time_column} {upper} :range_end"
        f" ORDER BY {time_column} ASC"
    )


def build_series_sql(source_object: str, columns: Sequence[str]) -> str:
    """按分钟桶聚合的 SQL。桶内 AVG 自动跳过 NULL，整桶全空则给 NULL。

    ⚠ 用 DATEDIFF 不用 DATEDIFF_BIG：以 2000-01-01 为原点，分钟差到 2026 年
    约 1.4×10⁷，离 int 上限很远，而 DATEDIFF 的兼容性更宽。
    Args: source_object, columns。
    """
    time_column = quote_identifier(SOURCE_TIME_COLUMN)
    bucket = (
        f"DATEDIFF(minute, '{BUCKET_ORIGIN}', {time_column}) / :bucket_minutes"
    )
    averages = ", ".join(
        f"AVG({quote_identifier(name)}) AS {quote_identifier(name)}"
        for name in columns
    )
    return (
        # 理由：两道防线——对象名与列名全部经 quote_identifier 的白名单
        # 校验并方括号引用（对象名入库前另经同一条正则），且所有取值
        # 一律走绑定参数，没有任何外部输入以字面量进入这段 SQL
        f"SELECT DATEADD(minute, ({bucket}) * :bucket_minutes,"  # noqa: S608
        f" '{BUCKET_ORIGIN}') AS {BUCKET_TIME_COLUMN}, {averages}"
        f" FROM {quote_identifier(source_object)}"
        f" WHERE {time_column} >= :range_start AND {time_column} < :range_end"
        f" GROUP BY {bucket}"
        f" ORDER BY {BUCKET_TIME_COLUMN} ASC"
    )


def build_extent_sql(source_object: str) -> str:
    """一个对象里数据的时间跨度。

    ⚠ 这里确实在拼 SQL：标识符不能参数化。对象名经 `quote_identifier` 的白名单
    校验并方括号引用，且入库前另经同一条正则。
    Args: source_object。
    """
    time_column = quote_identifier(SOURCE_TIME_COLUMN)
    return (
        # 理由：对象名与列名都经 quote_identifier 的白名单校验并方括号引用，
        # 没有任何外部输入以字面量进入这段 SQL
        f"SELECT MIN({time_column}) AS {_EXTENT_START},"  # noqa: S608
        f" MAX({time_column}) AS {_EXTENT_END}"
        f" FROM {quote_identifier(source_object)}"
    )


@dataclass(frozen=True)
class SourceExtent:
    """一个对象里数据的两端，都是 UTC 时刻。"""

    start: datetime
    end: datetime


class AcSourceReader:
    """外部只读库的读取面。时区换算与驱动异常收敛都收在这一层。"""

    def __init__(self, *, source: SqlSource, timezone: str) -> None:
        self._source = source
        # ⚠ 时区名非法要在装配时就炸，不能拖到第一次查询才发现
        self._zone = ZoneInfo(timezone)

    @property
    def timezone(self) -> str:
        return self._zone.key

    async def list_bindable_objects(
        self, required_columns: Sequence[str]
    ) -> list[str]:
        """列出列形状齐备的对象。

        ⚠ 按形状过滤，不按名字前缀：同前缀下混着几个只有 4 列、连时间列都
        没有的非时序视图，按名字过滤会把它们放进下拉框。
        Args: required_columns。
        """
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
        """厂商台账里的设备名，按设备号索引。

        ⚠ 它的文本字段带尾随回车符，不 strip 就会让「按设备号对上」永远失败。
        """
        # ⚠ 厂商名称表可缺失，不能因此阻断结构齐备的测点视图。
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
        """一个对象的「列名 → 数据类型」，对象不存在时给空字典。

        ⚠ 外库的标识符大小写不敏感，回来的表名未必与问的那个逐字相同，
        故按小写比对，否则存在的对象会被判成不存在。
        Args: source_object。
        """
        try:
            found = await self._source.describe_columns([source_object])
        except DependencyUnavailable as error:
            raise SourceUnavailable(_UNAVAILABLE) from error
        lowered = {name.lower(): columns for name, columns in found.items()}
        return lowered.get(source_object.lower(), {})

    async def fetch_extent(self, source_object: str) -> SourceExtent | None:
        """一个对象里数据的时间跨度；空表给 None。

        Args: source_object。
        """
        rows = await self._query(build_extent_sql(source_object), {})
        if not rows:
            return None
        return self._to_extent(rows[0])

    def _to_extent(self, row: Mapping[str, object]) -> SourceExtent | None:
        """回包的两端换算成 UTC；任一端不是时间就当作空表。

        Args: row。
        """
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
        """区间内的原始行，按时刻升序。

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
        """读取开机前一分钟末行。Args: source_object, moments, columns。"""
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
            # 标识符由目录校验，时刻仅通过绑定参数传入。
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
        """读取前半小时。Args: source_object, moments, columns。"""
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
        # 标识符经白名单引用，时间参数由驱动绑定。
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
        """读取两端均包含的分钟样本，用于严格截止于已知实测时刻的窗口。

        Args: source_object, columns, window, row_limit。"""
        sql = build_samples_sql(source_object, columns, is_end_inclusive=True)
        return await self._sample_rows(sql, columns, window, row_limit)

    async def _sample_rows(
        self,
        sql: str,
        columns: Sequence[str],
        window: TimeWindow,
        row_limit: int,
    ) -> list[SourceRow]:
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
        """区间内按桶聚合的行，按桶起点升序。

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
        try:
            return await self._source.fetch_all(sql, params)
        except DependencyUnavailable as error:
            raise SourceUnavailable(_UNAVAILABLE) from error


def _case_insensitive_map(row: Mapping[str, object]) -> dict[str, object]:
    """将外库返回行的列名统一折叠为小写，匹配 SQL Server 大小写不敏感元数据。"""
    return {key.lower(): value for key, value in row.items()}

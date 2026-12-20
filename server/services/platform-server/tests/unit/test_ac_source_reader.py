"""外库适配层时区换算、SQL 生成与异常收敛单元测试。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from lib.errors import DependencyUnavailable
from platform_server.apps.hvac.datasets import DATASET_RAW_MINUTE
from platform_server.apps.hvac.errors import (
    SourceObjectShapeMismatch,
    SourceUnavailable,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_reading_service import (
    list_source_objects,
)
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    build_extent_sql,
    build_samples_sql,
    build_series_sql,
    to_source_time,
    to_utc,
)

SHANGHAI = ZoneInfo("Asia/Shanghai")  # 单测外库业务时区
OBJECT = "KTStartData_K01"  # 单测外库对象名
TWO_COLUMNS = ("workshop_temp_avg", "fan_frequency")  # 单测查询指标列


def source_time(text: str) -> datetime:
    """解析外库无时区本地时间文本。

    Args: text。
    """
    return datetime.fromisoformat(text)


def test_utc_input_becomes_naive_local_time_for_the_source() -> None:
    """验证 UTC 输入转换为外库无时区本地时间。"""
    moment = datetime(2026, 8, 12, 0, 0, tzinfo=UTC)
    assert to_source_time(moment, SHANGHAI) == source_time(
        "2026-08-12T08:00:00"
    )


def test_the_source_naive_time_reads_back_as_utc() -> None:
    """验证外库无时区本地时间还原为 UTC 时刻。"""
    assert to_utc(source_time("2026-08-12T08:00:00"), SHANGHAI) == datetime(
        2026, 8, 12, 0, 0, tzinfo=UTC
    )


def test_the_two_conversions_are_inverse_of_each_other() -> None:
    """验证无夏令时时区下双向时区转换互为逆运算。"""
    moment = datetime(2026, 1, 31, 16, 30, tzinfo=UTC)
    assert to_utc(to_source_time(moment, SHANGHAI), SHANGHAI) == moment


def test_a_non_utc_input_is_converted_not_truncated() -> None:
    """验证非 UTC 带时区输入经正确换算而非直接截断时区。"""
    moment = datetime(2026, 8, 12, 5, 0, tzinfo=ZoneInfo("Asia/Tokyo"))
    assert to_source_time(moment, SHANGHAI) == source_time(
        "2026-08-12T04:00:00"
    )


def test_samples_sql_seeks_by_timestamp_and_never_offsets() -> None:
    """验证采样查询 SQL 按时间戳定位且不使用偏移分页。"""
    assert build_samples_sql(OBJECT, TWO_COLUMNS) == (
        "SELECT TOP (:row_limit) [CT], [workshop_temp_avg], [fan_frequency]"
        " FROM [KTStartData_K01]"
        " WHERE [CT] >= :anchor AND [CT] < :range_end"
        " ORDER BY [CT] ASC"
    )


def test_series_sql_groups_by_a_constant_bucket_origin() -> None:
    """验证聚合查询 SQL 以固定时间原点分桶分组。"""
    assert build_series_sql(OBJECT, ("workshop_temp_avg",)) == (
        "SELECT DATEADD(minute,"
        " (DATEDIFF(minute, '2000-01-01', [CT]) / :bucket_minutes)"
        " * :bucket_minutes, '2000-01-01') AS bucket_ts,"
        " AVG([workshop_temp_avg]) AS [workshop_temp_avg]"
        " FROM [KTStartData_K01]"
        " WHERE [CT] >= :range_start AND [CT] < :range_end"
        " GROUP BY DATEDIFF(minute, '2000-01-01', [CT]) / :bucket_minutes"
        " ORDER BY bucket_ts ASC"
    )


@pytest.mark.parametrize(
    "hostile",
    ["KT;DROP TABLE x", "KT-01", "KT 01", "KTStartData_K01\n", ""],
    ids=["statement", "hyphen", "space", "newline", "empty"],
)
def test_a_hostile_object_name_never_reaches_the_sql(hostile: str) -> None:
    """验证非法或恶意对象名在拼装 SQL 前被拒绝。

    Args: hostile。
    """
    with pytest.raises(ValueError, match="标识符不合法"):
        build_samples_sql(hostile, TWO_COLUMNS)


@dataclass
class StubSource:
    """提供预设行、列结构或异常响应的只读源测试桩。"""

    rows: list[dict[str, object]] = field(default_factory=list)
    columns: dict[str, dict[str, str]] = field(default_factory=dict)
    failure: Exception | None = None

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """记录查询请求并返回预设行或抛出预设故障。

        Args: sql, params。
        """
        self.asked = (sql, dict(params))
        if self.failure is not None:
            raise self.failure
        if "FROM [KTInfo]" in sql and not self.columns:
            raise DependencyUnavailable("厂商名称表不存在")
        return list(self.rows)

    async def describe_columns(
        self, object_names: Sequence[str]
    ) -> dict[str, dict[str, str]]:
        """按大小写不敏感匹配返回预设对象列结构。

        Args: object_names。
        """
        if self.failure is not None:
            raise self.failure
        wanted = {name.lower() for name in object_names}
        return {
            name: columns
            for name, columns in self.columns.items()
            if name.lower() in wanted
        }


def reader_over(source: StubSource) -> AcSourceReader:
    """基于测试桩构造空调外库读取器。

    Args: source。
    """
    return AcSourceReader(source=source, timezone="Asia/Shanghai")


def a_window() -> TimeWindow:
    """构造一天跨度的 UTC 测试区间。"""
    start = datetime(2026, 8, 12, 0, 0, tzinfo=UTC)
    return TimeWindow(start=start, end=start + timedelta(days=1))


async def test_discovery_without_vendor_captions_keeps_bindable_views() -> None:
    """验证缺少厂商名称表时仍保留可绑定视图对象。"""
    source = StubSource(rows=[{"object_name": OBJECT}])
    result = await list_source_objects(
        reader_over(source), dataset=DATASET_RAW_MINUTE
    )
    assert [(item.name, item.caption) for item in result.items] == [
        (OBJECT, None)
    ]


async def test_vendor_captions_are_read_when_the_table_exists() -> None:
    """验证厂商名称表存在时读取并清洗设备显示名。"""
    source = StubSource(
        columns={"KTInfo": {"device_id": "varchar", "Caption": "varchar"}},
        rows=[{"device_id": "K01\r", "Caption": "一车间东\r"}],
    )
    assert await reader_over(source).list_captions() == {"K01": "一车间东"}


async def test_caption_discovery_does_not_hide_connection_failure() -> None:
    """验证名称发现阶段不吞掉连接故障异常。"""
    source = StubSource(failure=DependencyUnavailable("外库挂了"))
    with pytest.raises(SourceUnavailable):
        await reader_over(source).list_captions()


async def test_a_driver_outage_surfaces_as_a_source_level_error() -> None:
    """验证取数时的底层依赖异常收敛为源级别异常。"""
    source = StubSource(failure=DependencyUnavailable("外库挂了"))
    with pytest.raises(SourceUnavailable):
        await reader_over(source).fetch_samples(
            source_object=OBJECT,
            columns=TWO_COLUMNS,
            window=a_window(),
            row_limit=10,
        )


async def test_a_driver_outage_during_discovery_is_also_converted() -> None:
    """验证结构发现时的底层依赖异常同样收敛为源级别异常。"""
    source = StubSource(failure=DependencyUnavailable("外库挂了"))
    with pytest.raises(SourceUnavailable):
        await reader_over(source).describe(OBJECT)


async def test_describe_matches_the_object_name_case_insensitively() -> None:
    """验证列结构查询对对象名大小写不敏感。"""
    source = StubSource(columns={OBJECT: {"CT": "datetime"}})
    found = await reader_over(source).describe(OBJECT.lower())
    assert found == {"CT": "datetime"}


async def test_an_unknown_object_describes_as_no_columns() -> None:
    """验证未知对象返回空列字典。"""
    assert await reader_over(StubSource()).describe(OBJECT) == {}


async def test_a_time_column_that_is_not_a_time_is_a_shape_mismatch() -> None:
    """验证时间列类型非时间时抛出形状不匹配异常。"""
    source = StubSource(rows=[{"CT": "2026-08-12", "workshop_temp_avg": 1.0}])
    with pytest.raises(SourceObjectShapeMismatch):
        await reader_over(source).fetch_samples(
            source_object=OBJECT,
            columns=TWO_COLUMNS,
            window=a_window(),
            row_limit=10,
        )


async def test_the_bound_parameters_carry_local_time_not_utc() -> None:
    """验证采样查询绑定参数使用本地时间而非 UTC。"""
    source = StubSource(rows=[])
    await reader_over(source).fetch_samples(
        source_object=OBJECT,
        columns=TWO_COLUMNS,
        window=a_window(),
        row_limit=7,
    )
    assert source.asked[1] == {
        "row_limit": 7,
        "anchor": source_time("2026-08-12T08:00:00"),
        "range_end": source_time("2026-08-13T08:00:00"),
    }


async def test_buckets_bind_the_chosen_width_and_the_local_range() -> None:
    """验证聚合桶查询正确绑定桶宽与本地时间区间。"""
    source = StubSource(rows=[])
    await reader_over(source).fetch_buckets(
        source_object=OBJECT,
        columns=TWO_COLUMNS,
        window=a_window(),
        bucket_minutes=30,
    )
    assert source.asked[1] == {
        "bucket_minutes": 30,
        "range_start": source_time("2026-08-12T08:00:00"),
        "range_end": source_time("2026-08-13T08:00:00"),
    }


def test_extent_sql_seeks_both_ends_of_the_clustered_key() -> None:
    """验证时间范围查询 SQL 直接取时间列最小与最大值。"""
    assert build_extent_sql(OBJECT) == (
        "SELECT MIN([CT]) AS range_start, MAX([CT]) AS range_end"
        " FROM [KTStartData_K01]"
    )


async def test_the_extent_comes_back_as_utc() -> None:
    """验证返回的时间范围边界转换为 UTC 时刻。"""
    source = StubSource(
        rows=[
            {
                "range_start": source_time("2023-01-01T08:00:00"),
                "range_end": source_time("2026-08-12T08:00:00"),
            }
        ]
    )
    extent = await reader_over(source).fetch_extent(OBJECT)
    assert extent is not None
    assert extent.start == datetime(2023, 1, 1, tzinfo=UTC)
    assert extent.end == datetime(2026, 8, 12, tzinfo=UTC)


async def test_an_empty_object_has_no_extent() -> None:
    """验证空结果集对应的时间范围为空。"""
    assert await reader_over(StubSource(rows=[])).fetch_extent(OBJECT) is None


async def test_null_bounds_count_as_no_extent() -> None:
    """验证起止边界均为空值时返回空时间范围。"""
    source = StubSource(rows=[{"range_start": None, "range_end": None}])
    assert await reader_over(source).fetch_extent(OBJECT) is None


async def test_an_unreachable_source_fails_the_extent_query() -> None:
    """验证时间范围查询中的底层依赖异常收敛为源级别异常。"""
    source = StubSource(failure=DependencyUnavailable("down"))
    with pytest.raises(SourceUnavailable):
        await reader_over(source).fetch_extent(OBJECT)


async def test_before_startups_uses_only_the_minute_before_each_event() -> None:
    """验证开机前取样仅读取每个事件前一分钟内的读数。"""
    start = datetime(2026, 9, 1, tzinfo=UTC)
    samples = StubSource(
        rows=[
            {
                "started_at": source_time("2026-09-01T08:00:00"),
                "CT": source_time("2026-09-01T07:59:00"),
                "fan_frequency": 0.0,
            }
        ]
    )
    missing = start + timedelta(days=1)
    found = await reader_over(samples).before_startups(
        OBJECT, [start, missing], TWO_COLUMNS
    )
    assert set(found) == {start}
    assert found[start].ts == start - timedelta(minutes=1)
    assert found[start].values == {
        "workshop_temp_avg": None,
        "fan_frequency": 0.0,
    }
    sql, params = samples.asked
    assert "[CT] >= DATEADD(minute, -1, events.started_at)" in sql
    assert "[CT] < events.started_at ORDER BY [CT] DESC" in sql
    assert params["t0"] == source_time("2026-09-01T08:00:00")

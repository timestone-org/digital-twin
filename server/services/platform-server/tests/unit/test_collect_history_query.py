"""归档宽表查询语句构造与参数绑定契约测试。

覆盖表名限定、参数化绑定、时间与桶宽类型保留以及显式时区校验。
"""

import uuid
from datetime import UTC, datetime, timedelta

from platform_server.apps.collect.crud import (
    HistoryCursor,
    HistoryWindow,
    PointRef,
    build_aggregate_query,
    build_range_query,
)

SOURCE_ID = uuid.UUID("0192f0c0-0000-7000-8000-0000000000c1")  # 测试数据源 ID
RANGE_START = datetime(2026, 8, 1, tzinfo=UTC)  # 查询起始时间
RANGE_END = datetime(2026, 8, 2, tzinfo=UTC)  # 查询结束时间


def build_window(*, row_limit: int = 100) -> HistoryWindow:
    """一个两点位的查询窗口。

    Args: row_limit。
    """
    return HistoryWindow(
        points=(
            PointRef(source_id=SOURCE_ID, point_code="outlet_temp"),
            PointRef(source_id=SOURCE_ID, point_code="inlet_temp"),
        ),
        range_start=RANGE_START,
        range_end=RANGE_END,
        row_limit=row_limit,
    )


def test_the_table_name_is_fully_qualified_to_the_collect_schema() -> None:
    """验证查询语句使用带 schema 前缀的完整表名。"""
    sql, _ = build_range_query(build_window(), None)
    assert "collect.point_history" in sql


def test_point_codes_travel_as_bound_parameters() -> None:
    """验证点位编码与数据源 ID 均通过绑定参数传递。"""
    sql, params = build_range_query(build_window(), None)
    assert "outlet_temp" not in sql
    assert params["code_0"] == "outlet_temp"
    assert params["code_1"] == "inlet_temp"
    assert params["source_0"] == str(SOURCE_ID)


def test_the_range_is_bounded_on_both_sides() -> None:
    """验证时间范围查询包含起止双侧边界条件。"""
    sql, params = build_range_query(build_window(), None)
    assert "ts >= :range_start" in sql
    assert "ts < :range_end" in sql
    assert params["range_start"] == RANGE_START
    assert params["range_end"] == RANGE_END


def test_the_range_binds_datetimes_not_their_text_form() -> None:
    """验证时间范围边界绑定为 datetime 对象。"""
    _, params = build_range_query(build_window(), None)
    assert isinstance(params["range_start"], datetime)
    assert isinstance(params["range_end"], datetime)


def test_the_first_page_has_no_cursor_clause() -> None:
    """验证首页查询不包含游标过滤条件。"""
    sql, params = build_range_query(build_window(), None)
    assert "after_ts" not in sql
    assert "after_ts" not in params


def test_the_cursor_clause_orders_by_the_full_key() -> None:
    """验证游标过滤条件按完整复合键比较并绑定参数。"""
    cursor = HistoryCursor(
        ts=RANGE_START, source_id=str(SOURCE_ID), point_code="outlet_temp"
    )
    sql, params = build_range_query(build_window(), cursor)
    assert "(ts, source_id, point_code)" in sql
    assert params["after_ts"] == RANGE_START
    assert params["after_source_id"] == str(SOURCE_ID)
    assert params["after_point_code"] == "outlet_temp"


def test_the_cursor_anchor_binds_a_datetime_not_its_text_form() -> None:
    """验证游标时间锚点绑定为 datetime 对象。"""
    cursor = HistoryCursor(
        ts=RANGE_START, source_id=str(SOURCE_ID), point_code="outlet_temp"
    )
    _, params = build_range_query(build_window(), cursor)
    assert isinstance(params["after_ts"], datetime)


def test_rows_come_back_in_a_deterministic_order() -> None:
    """验证查询语句按复合键固定升序排序。"""
    sql, _ = build_range_query(build_window(), None)
    assert "ORDER BY ts ASC, source_id ASC, point_code ASC" in sql


def test_the_row_limit_is_a_bound_parameter() -> None:
    """验证返回行数上限通过绑定参数传递。"""
    sql, params = build_range_query(build_window(row_limit=7), None)
    assert "LIMIT :row_limit" in sql
    assert params["row_limit"] == 7


def test_the_bucket_carries_an_explicit_timezone() -> None:
    """验证聚合时间桶显式绑定时区参数与桶宽。"""
    sql, params = build_aggregate_query(
        build_window(),
        aggregate_sql="avg(value_num)",
        interval=timedelta(minutes=15),
        timezone="Asia/Shanghai",
    )
    assert "timezone => :bucket_timezone" in sql
    assert params["bucket_timezone"] == "Asia/Shanghai"
    assert params["bucket_width"] == timedelta(minutes=15)


def test_the_bucket_width_binds_a_timedelta_not_its_text_form() -> None:
    """验证聚合桶宽绑定为 timedelta 对象。"""
    _, params = build_aggregate_query(
        build_window(),
        aggregate_sql="avg(value_num)",
        interval=timedelta(minutes=15),
        timezone="UTC",
    )
    assert isinstance(params["bucket_width"], timedelta)


def test_the_aggregate_expression_reaches_the_select_list() -> None:
    """验证指定的聚合表达式及样本计数字段出现在查询列中。"""
    sql, _ = build_aggregate_query(
        build_window(),
        aggregate_sql="max(value_num)",
        interval=timedelta(hours=1),
        timezone="UTC",
    )
    assert "max(value_num) AS bucket_value" in sql
    assert "count(value_num) AS sample_count" in sql


def test_buckets_are_grouped_per_point() -> None:
    """验证聚合查询按数据源、点位与时间桶分组并有序返回。"""
    sql, _ = build_aggregate_query(
        build_window(),
        aggregate_sql="avg(value_num)",
        interval=timedelta(days=1),
        timezone="UTC",
    )
    assert "GROUP BY source_id, point_code, bucket_start" in sql
    assert "ORDER BY bucket_start ASC, source_id ASC, point_code ASC" in sql

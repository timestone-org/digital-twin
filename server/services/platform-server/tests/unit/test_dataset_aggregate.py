"""校验数据集八档聚合 SQL 生成、时区与范围约束及增量接力计算契约。"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from platform_server.apps.dataset.protocols import AGG_FUNCS
from platform_server.apps.dataset.services.aggregate import (
    AGGREGATE_SQL,
    NUM_COUNT,
    TEXT_COUNT,
    BucketWindow,
    PointColumn,
    UnknownAggregate,
    aggregate_cells,
    build_bucket_query,
    build_previous_end_query,
    lookback_span,
    required_aggs,
)
from unit.dataset_fakes import PREVIOUS_END_MARKER, FakeHistory

SHANGHAI = "Asia/Shanghai"  # 测试时区
SOURCE_ID = uuid.UUID("0192f0c0-0000-7000-8000-00000000abcd")  # 测试数据源 ID
POINT_CODE = "meter_kwh"  # 测试点位编码
NODE_KEY = f"{SOURCE_ID}:{POINT_CODE}"  # 测试点位键
HOUR = timedelta(hours=1)  # 桶时间间隔
FIRST = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)  # 首个时间桶起点


def window(count: int = 3) -> BucketWindow:
    """构造连续整点时间桶窗口。

    Args: count。
    """
    return BucketWindow(
        starts=tuple(FIRST + HOUR * step for step in range(count)),
        interval=HOUR,
        timezone=SHANGHAI,
    )


def column(agg: str, *, key: str = "用电量") -> PointColumn:
    """构造测试点位汇总列定义。

    Args: agg, key。
    """
    return PointColumn(
        key=key,
        node_key=NODE_KEY,
        agg=agg,
        source_id=SOURCE_ID,
        point_code=POINT_CODE,
    )


def bucket_row(step: int, **values: Any) -> dict[str, object]:
    """构造分桶查询结果行。

    Args: step, values。
    """
    row: dict[str, object] = {
        "source_id": SOURCE_ID,
        "point_code": POINT_CODE,
        "bucket_start": FIRST + HOUR * step,
        NUM_COUNT: 1,
        TEXT_COUNT: 0,
    }
    row.update(values)
    return row


async def cells_of(
    history: FakeHistory, columns: list[PointColumn], count: int = 3
) -> dict[datetime, dict[str, Any]]:
    """执行聚合计算并返回各桶各列的单元格值映射。

    Args: history, columns, count。
    """
    found = await aggregate_cells(
        history, columns=columns, window=window(count)
    )
    return {
        bucket: {key: cell.value for key, cell in row.items()}
        for bucket, row in found.items()
    }


def test_the_whitelist_carries_all_eight_and_only_those() -> None:
    """验证聚合表达式白名单与约定聚合函数集合一致。"""
    assert sorted(AGGREGATE_SQL) == sorted(AGG_FUNCS)


@pytest.mark.parametrize(
    ("agg", "fragment"),
    [
        ("avg", "avg(value_num)"),
        ("min", "min(value_num)"),
        ("max", "max(value_num)"),
        ("sum", "sum(value_num)"),
        ("count", "count(value_num)"),
        ("first", "first(value_num, ts) FILTER (WHERE value_num IS NOT NULL)"),
        ("last", "last(value_num, ts) FILTER (WHERE value_num IS NOT NULL)"),
        ("delta", "last(value_num, ts) FILTER (WHERE value_num IS NOT NULL)"),
    ],
)
def test_each_mode_renders_the_expression_it_promises(
    agg: str, fragment: str
) -> None:
    """验证各聚合模式生成预期的 SQL 表达式。

    Args: agg, fragment。
    """
    sql, _ = build_bucket_query([column(agg)], aggs=[agg], window=window())
    assert f"{fragment} AS {agg}_value" in sql


def test_the_last_and_first_modes_filter_out_the_empty_readings() -> None:
    """验证首值与末值聚合表达式过滤空数值样本。"""
    for agg in ("last", "first"):
        assert "FILTER (WHERE value_num IS NOT NULL)" in AGGREGATE_SQL[agg]


def test_the_bucket_query_carries_the_dataset_timezone() -> None:
    """验证分桶查询绑定数据集时区和时间间隔参数。"""
    sql, params = build_bucket_query(
        [column("avg")], aggs=["avg"], window=window()
    )
    assert (
        "time_bucket(CAST(:bucket_width AS interval),"
        " ts AT TIME ZONE :bucket_timezone) AT TIME ZONE :bucket_timezone"
    ) in sql
    assert params["bucket_timezone"] == SHANGHAI
    assert params["bucket_width"] == HOUR


def test_the_bucket_query_is_bounded_on_both_ends() -> None:
    """验证分桶查询同时限定时间范围上下界。"""
    sql, params = build_bucket_query(
        [column("avg")], aggs=["avg"], window=window()
    )
    assert "ts >= :range_start AND ts < :range_end" in sql
    assert params["range_start"] == FIRST
    assert params["range_end"] == FIRST + HOUR * 3


def test_the_point_identity_travels_as_bound_parameters() -> None:
    """验证数据源与点位编码通过参数绑定传入查询。"""
    sql, params = build_bucket_query(
        [column("avg")], aggs=["avg"], window=window()
    )
    assert POINT_CODE not in sql
    assert params["code_0"] == POINT_CODE
    assert params["source_0"] == str(SOURCE_ID)


def test_an_unknown_aggregate_is_loud() -> None:
    """验证未知聚合模式会抛出异常。"""
    with pytest.raises(UnknownAggregate):
        required_aggs([column("aggregat")])


@pytest.mark.parametrize(
    ("interval", "expected"),
    [
        (timedelta(seconds=1), timedelta(hours=6)),
        (timedelta(minutes=1), timedelta(hours=6)),
        (timedelta(hours=1), timedelta(days=1)),
        (timedelta(days=1), timedelta(days=2)),
    ],
)
def test_the_lookback_is_clamped_on_both_sides(
    interval: timedelta, expected: timedelta
) -> None:
    """验证回溯窗口长度限制在上下界范围内。

    Args: interval, expected。
    """
    assert lookback_span(interval) == expected


def test_the_subtrahend_query_has_a_floor() -> None:
    """验证增量前值查询包含时间下界与回溯参数。"""
    sql, params = build_previous_end_query([column("delta")], window=window())
    assert "ts >= :range_start AND ts < :range_end" in sql
    assert "bucket_start AT TIME ZONE 'UTC'" in sql
    assert "- CAST(:lookback_span AS interval)) AT TIME ZONE 'UTC'" in sql
    assert params["lookback_start"] == FIRST - timedelta(days=1)


async def test_the_seven_in_bucket_modes_read_their_own_column() -> None:
    """验证七种桶内聚合模式各自读取对应的结果列。"""
    history = FakeHistory(
        buckets=[
            bucket_row(
                0,
                avg_value=2.5,
                min_value=1.0,
                max_value=4.0,
                sum_value=5.0,
                count_value=2,
                first_value=1.0,
                last_value=4.0,
                **{NUM_COUNT: 2},
            )
        ]
    )
    columns = [
        column(agg, key=agg)
        for agg in ("avg", "min", "max", "sum", "count", "first", "last")
    ]
    found = await cells_of(history, columns)
    assert found[FIRST] == {
        "avg": 2.5,
        "min": 1.0,
        "max": 4.0,
        "sum": 5.0,
        "count": 2,
        "first": 1.0,
        "last": 4.0,
    }


async def test_a_bucket_with_no_samples_is_absent_rather_than_zero() -> None:
    """验证无样本的时间桶不会生成零值记录。"""
    history = FakeHistory(buckets=[bucket_row(0, avg_value=2.5)])
    found = await cells_of(history, [column("avg")])
    assert list(found) == [FIRST]


async def test_a_count_of_zero_is_blank_not_zero() -> None:
    """验证无数值样本时 count 结果为空而非零。"""
    history = FakeHistory(
        buckets=[bucket_row(0, count_value=0, **{NUM_COUNT: 0})]
    )
    found = await cells_of(history, [column("count")])
    assert found[FIRST]["用电量"] is None


async def test_a_text_point_on_a_numeric_mode_is_blank_and_does_not_raise() -> (
    None
):
    """验证文本点位使用数值聚合模式时返回空值而不抛异常。"""
    history = FakeHistory(
        buckets=[bucket_row(0, avg_value=None, **{NUM_COUNT: 0, TEXT_COUNT: 3})]
    )
    found = await cells_of(history, [column("avg")])
    assert found[FIRST]["用电量"] is None


async def test_last_falls_back_to_the_text_reading() -> None:
    """验证末值聚合在无数值样本时回退为文本读数并采用文本样本数。"""
    history = FakeHistory(
        buckets=[
            bucket_row(
                0,
                last_value=None,
                last_text="运行",
                **{NUM_COUNT: 0, TEXT_COUNT: 3},
            )
        ]
    )
    found = await aggregate_cells(
        FakeHistory(buckets=history.buckets),
        columns=[column("last")],
        window=window(),
    )
    cell = found[FIRST]["用电量"]
    assert cell.value == "运行"
    assert cell.samples == 3


async def test_delta_subtracts_the_previous_bucket_end() -> None:
    """验证增量模式以前一桶末值作为减数计算。"""
    history = FakeHistory(
        buckets=[
            bucket_row(0, delta_value=110.0),
            bucket_row(1, delta_value=135.0),
        ],
        previous=[
            {
                "source_id": SOURCE_ID,
                "point_code": POINT_CODE,
                "value_num": 100.0,
            }
        ],
    )
    found = await cells_of(history, [column("delta")])
    assert found[FIRST]["用电量"] == 10.0
    assert found[FIRST + HOUR]["用电量"] == 25.0


async def test_delta_without_a_previous_end_is_blank() -> None:
    """验证缺少前桶末值时增量结果为空。"""
    history = FakeHistory(buckets=[bucket_row(0, delta_value=110.0)])
    found = await cells_of(history, [column("delta")])
    assert found[FIRST]["用电量"] is None


async def test_a_counter_reset_leaves_the_cell_blank_not_zero() -> None:
    """验证计数器回退时当前桶增量为空且后续桶继续正常接力。"""
    history = FakeHistory(
        buckets=[
            bucket_row(0, delta_value=110.0),
            bucket_row(1, delta_value=5.0),
            bucket_row(2, delta_value=9.0),
        ],
        previous=[
            {
                "source_id": SOURCE_ID,
                "point_code": POINT_CODE,
                "value_num": 100.0,
            }
        ],
    )
    found = await cells_of(history, [column("delta")])
    assert found[FIRST]["用电量"] == 10.0
    assert found[FIRST + HOUR]["用电量"] is None
    assert found[FIRST + HOUR * 2]["用电量"] == 4.0


async def test_an_empty_bucket_in_the_middle_does_not_break_the_relay() -> None:
    """验证中间出现空桶时增量计算仍沿用上一个有效末值。"""
    history = FakeHistory(
        buckets=[
            bucket_row(0, delta_value=110.0),
            bucket_row(2, delta_value=150.0),
        ],
        previous=[
            {
                "source_id": SOURCE_ID,
                "point_code": POINT_CODE,
                "value_num": 100.0,
            }
        ],
    )
    found = await cells_of(history, [column("delta")])
    assert FIRST + HOUR not in found
    assert found[FIRST + HOUR * 2]["用电量"] == 40.0


async def test_no_subtrahend_query_runs_when_nothing_asks_for_delta() -> None:
    """验证不含增量列时不发起前值查询。"""
    history = FakeHistory(buckets=[bucket_row(0, avg_value=1.0)])
    await cells_of(history, [column("avg")])
    assert all(PREVIOUS_END_MARKER not in sql for sql, _ in history.queries)


async def test_two_modes_on_one_point_share_a_single_scan() -> None:
    """验证同一点位上的多种聚合模式合并为一次查询。"""
    history = FakeHistory(buckets=[bucket_row(0, avg_value=2.5, max_value=4.0)])
    found = await cells_of(
        history, [column("avg", key="均值"), column("max", key="峰值")]
    )
    assert found[FIRST] == {"均值": 2.5, "峰值": 4.0}
    assert len(history.queries) == 1


async def test_a_table_with_no_point_columns_asks_the_archive_nothing() -> None:
    """验证无点位列时不查询历史归档并返回空字典。"""
    history = FakeHistory()
    assert await aggregate_cells(history, columns=[], window=window()) == {}
    assert history.queries == []

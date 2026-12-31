"""验证时间重采样算子的时区对齐、空桶处理及各类聚合语义。"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    AGG_FUNCS,
    Frame,
    FrameColumn,
    OperatorError,
    registry,
)

KEY = "读数"  # 测试数值列名。
LABEL = "标记"  # 测试文本列名。
HOUR_MS = 3_600_000  # 一小时对应的毫秒数。
DAY_MS = 86_400_000  # 一天对应的毫秒数。
# 东八区相对 UTC 的分钟偏移量。
TZ_MINUTES = 480


def _frame(
    rows: list[tuple[float | None, str | None]], index: list[int] | None
) -> Frame:
    """构造包含数值列、文本列与时间索引的测试数据帧。

    Args: rows, index。
    """
    return Frame(
        columns=(
            FrameColumn(key=KEY, name=KEY, dtype="number"),
            FrameColumn(key=LABEL, name=LABEL, dtype="string"),
        ),
        rows=tuple(rows),
        index=None if index is None else tuple(index),
    )


def _resampled(frame: Frame, *, tz: int = 0, **config: Any) -> Frame:
    """使用指定时区和配置执行重采样并返回结果数据帧。

    Args: frame, tz, config。
    """
    operator, _ = registry.build("resample", config)
    operator.bind_runtime(tz_offset_minutes=tz, split_plan=None)
    produced = operator.run({"frame": frame})["frame"]
    assert isinstance(produced, Frame)
    return produced


def test_rows_in_the_same_hour_fold_into_one() -> None:
    """验证同一小时内的多行合并为单行并以桶起点为索引。"""
    frame = _frame(
        [(1.0, "甲"), (3.0, "乙"), (10.0, "丙")],
        [0, HOUR_MS // 2, HOUR_MS],
    )
    got = _resampled(frame, bucket="1h", agg="avg")
    assert got.row_count == 2
    assert got.values_of(KEY) == [2.0, 10.0]
    assert got.index == (0, HOUR_MS)


def test_an_empty_stretch_produces_no_row() -> None:
    """验证空时间桶不会补齐生成数据行。"""
    frame = _frame([(1.0, "甲"), (2.0, "乙")], [0, HOUR_MS * 5])
    got = _resampled(frame, bucket="1h", agg="avg")
    assert got.row_count == 2
    assert got.index == (0, HOUR_MS * 5)


def test_the_day_bucket_aligns_to_the_business_timezone() -> None:
    """验证按日重采样对齐到指定业务时区零点。"""
    frame = _frame([(1.0, "甲"), (2.0, "乙")], [HOUR_MS * 16, HOUR_MS * 17])
    same_day = _resampled(frame, bucket="1d", agg="avg", tz=TZ_MINUTES)
    assert same_day.row_count == 1
    assert same_day.index == (DAY_MS - TZ_MINUTES * 60_000,)


def test_the_same_rows_split_in_two_under_utc() -> None:
    """验证同一批数据在 UTC 时区下按跨日拆分为两行。"""
    frame = _frame([(1.0, "甲"), (2.0, "乙")], [HOUR_MS * 23, HOUR_MS * 25])
    assert _resampled(frame, bucket="1d", agg="avg", tz=0).row_count == 2


@pytest.mark.parametrize(
    ("agg", "expected"),
    [
        ("avg", 3.0),
        ("sum", 9.0),
        ("min", 1.0),
        ("max", 5.0),
        ("first", 1.0),
        ("last", 5.0),
        ("delta", 4.0),
        ("count", 3.0),
    ],
)
def test_each_aggregation_folds_the_bucket_its_own_way(
    agg: str, expected: float
) -> None:
    """验证各聚合函数的分桶计算结果。

    Args: agg, expected。
    """
    frame = _frame([(1.0, "甲"), (3.0, "乙"), (5.0, "丙")], [0, 1000, 2000])
    got = _resampled(frame, bucket="1h", agg=agg)
    assert got.values_of(KEY) == [expected]


def test_every_aggregation_in_the_roster_really_folds() -> None:
    """验证所有注册的聚合函数均可正常执行分桶。"""
    frame = _frame([(1.0, "甲"), (2.0, "乙")], [0, 1000])
    for agg in AGG_FUNCS:
        assert _resampled(frame, bucket="1h", agg=agg).row_count == 1


def test_a_blank_does_not_drag_the_average_down() -> None:
    """验证空值不参与均值聚合且不被视为零。"""
    frame = _frame([(4.0, "甲"), (None, "乙")], [0, 1000])
    assert _resampled(frame, bucket="1h", agg="avg").values_of(KEY) == [4.0]


def test_a_bucket_with_only_blanks_stays_blank() -> None:
    """验证全空桶的聚合结果仍保持空值。"""
    frame = _frame([(None, "甲"), (None, "乙")], [0, 1000])
    assert _resampled(frame, bucket="1h", agg="avg").values_of(KEY) == [None]


def test_a_text_column_takes_the_last_value_in_the_bucket() -> None:
    """验证文本列取桶内最后一个非空值。"""
    frame = _frame([(1.0, "甲"), (2.0, None), (3.0, "丙")], [0, 1000, 2000])
    assert _resampled(frame, bucket="1h", agg="sum").values_of(LABEL) == ["丙"]


def test_data_without_a_timestamp_is_refused() -> None:
    """验证缺少时间索引的数据触发算子异常。"""
    with pytest.raises(OperatorError, match="时间索引"):
        _resampled(_frame([(1.0, "甲")], None), bucket="1h", agg="avg")


@pytest.mark.parametrize(
    ("agg", "expected"),
    [("delta", 20.0), ("first", 10.0), ("last", 30.0)],
)
def test_order_sensitive_aggs_follow_time_not_row_order(
    agg: str, expected: float
) -> None:
    """验证时序敏感聚合在行序打乱时仍按时间戳顺序计算。

    Args: agg, expected。
    """
    minute = HOUR_MS // 60
    frame = _frame(
        [(30.0, "丙"), (10.0, "甲"), (20.0, "乙")],
        [2 * minute, 0, minute],
    )
    got = _resampled(frame, bucket="1h", agg=agg)
    assert got.values_of(KEY) == [expected]
    assert got.values_of(LABEL) == ["丙"]

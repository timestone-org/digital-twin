"""验证时间特征算子的派生列计算、时区口径与错误校验。"""

from datetime import UTC, datetime
from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    OperatorError,
    registry,
)
from platform_server.apps.modeling.operators.frame import ROLE_FEATURE

KEY = "温度"  # 测试用数值列键名
# 周一测试时间戳（UTC 01:00）
MONDAY_UTC_MS = int(datetime(2026, 1, 5, 1, 0, tzinfo=UTC).timestamp() * 1000)
# 周六测试时间戳（UTC 01:00）
SATURDAY_UTC_MS = int(
    datetime(2026, 1, 10, 1, 0, tzinfo=UTC).timestamp() * 1000
)
TZ_MINUTES = 480  # 默认业务时区偏移分钟数


def _frame(moments: list[int], *, extra: str | None = None) -> Frame:
    """构造带时间索引与可选附加列的测试数据帧。Args: moments, extra。"""
    columns = [
        FrameColumn(key=KEY, name=KEY, dtype="number", role=ROLE_FEATURE)
    ]
    if extra is not None:
        columns.append(FrameColumn(key=extra, name=extra, dtype="number"))
    rows = tuple(
        (float(index),) if extra is None else (float(index), 0.0)
        for index in range(len(moments))
    )
    return Frame(columns=tuple(columns), rows=rows, index=tuple(moments))


def _made(frame: Frame, *, tz: int = TZ_MINUTES, **config: Any) -> Frame:
    """执行时间特征算子并返回输出帧。Args: frame, tz, config。"""
    operator, _ = registry.build("time_feature", config)
    operator.bind_runtime(tz_offset_minutes=tz, split_plan=None)
    produced = operator.run({"frame": frame})["frame"]
    assert isinstance(produced, Frame)
    return produced


def test_the_hour_is_the_local_one() -> None:
    """验证小时特征按业务时区偏移计算。"""
    got = _made(_frame([MONDAY_UTC_MS]), parts=["hour"])
    assert got.values_of("ts_hour") == [9.0]


def test_the_same_moment_reads_differently_under_utc() -> None:
    """验证同一时刻在零时区下输出对应 UTC 小时。"""
    got = _made(_frame([MONDAY_UTC_MS]), tz=0, parts=["hour"])
    assert got.values_of("ts_hour") == [1.0]


def test_the_weekday_and_weekend_flag_agree() -> None:
    """验证星期特征与周末标记取值一致。"""
    got = _made(
        _frame([MONDAY_UTC_MS, SATURDAY_UTC_MS]),
        parts=["dayofweek", "is_weekend"],
    )
    assert got.values_of("ts_dayofweek") == [0.0, 5.0]
    assert got.values_of("ts_is_weekend") == [0.0, 1.0]


def test_the_original_columns_are_kept_in_order() -> None:
    """验证原有列顺序不变且派生列追加在末尾。"""
    got = _made(_frame([MONDAY_UTC_MS]), parts=["hour", "month"])
    assert got.keys == (KEY, "ts_hour", "ts_month")


def test_the_declaration_matches_what_it_really_makes() -> None:
    """验证算子静态列声明与实际输出列名一致。"""
    operator = registry.get("time_feature")
    config = operator.CONFIG_MODEL.model_validate({"parts": ["hour", "month"]})
    declared = operator.describe_columns(config, {"frame": (KEY,)})
    got = _made(_frame([MONDAY_UTC_MS]), parts=["hour", "month"])
    assert declared["frame"] == got.keys


def test_the_same_part_twice_makes_one_column() -> None:
    """验证重复配置同一时间特征项仅生成一列。"""
    got = _made(_frame([MONDAY_UTC_MS]), parts=["hour", "hour"])
    assert got.keys == (KEY, "ts_hour")


def test_a_name_clash_is_refused() -> None:
    """验证派生列名与输入列冲突时抛出算子错误。"""
    frame = _frame([MONDAY_UTC_MS], extra="ts_hour")
    with pytest.raises(OperatorError, match="ts_hour"):
        _made(frame, parts=["hour"])


def test_data_without_a_moment_is_refused() -> None:
    """验证缺少时间索引的数据帧会被拒绝。"""
    frame = Frame(
        columns=(FrameColumn(key=KEY, name=KEY, dtype="number"),),
        rows=((1.0,),),
    )
    with pytest.raises(OperatorError, match="时刻"):
        _made(frame, parts=["hour"])

"""验证滞后与滚动特征在输入乱序时告警且忽略同刻重复行。"""

import pytest

from platform_server.apps.modeling.operators import Frame, FrameColumn, registry
from platform_server.apps.modeling.operators.windowblocks import (
    OUT_OF_ORDER_ALERT,
)
from unit.modeling_fakes import alerts_of

MINUTE = 60_000  # 一分钟对应的毫秒数


def _frame(index: tuple[int, ...]) -> Frame:
    """按给定时间戳索引构造单列数据帧。Args: index。"""
    return Frame(
        columns=(FrameColumn(key="温度", name="温度", dtype="number"),),
        rows=tuple((float(seat),) for seat in range(len(index))),
        index=index,
    )


def _alerts(code: str, index: tuple[int, ...], **config: object) -> list[str]:
    """运行窗口算子并返回报告告警列表。Args: code, index, config。"""
    operator, _ = registry.build(code, {"columns": ["温度"], **config})
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run({"frame": _frame(index)})
    return alerts_of(operator.report()[0])


@pytest.mark.parametrize(
    ("code", "config"),
    [("lag_feature", {"lags": [1]}), ("rolling_feature", {"window": 2})],
)
def test_rows_out_of_time_order_raise_an_alert(
    code: str, config: dict[str, object]
) -> None:
    """验证输入行非时间升序时触发乱序告警。Args: code, config。"""
    assert OUT_OF_ORDER_ALERT in _alerts(
        code, (MINUTE, 0, 2 * MINUTE), **config
    )


@pytest.mark.parametrize(
    ("code", "config"),
    [("lag_feature", {"lags": [1]}), ("rolling_feature", {"window": 2})],
)
def test_duplicate_moments_are_not_out_of_order(
    code: str, config: dict[str, object]
) -> None:
    """验证相同时间戳的重复行不触发乱序告警。Args: code, config。"""
    assert OUT_OF_ORDER_ALERT not in _alerts(code, (0, 0, MINUTE), **config)

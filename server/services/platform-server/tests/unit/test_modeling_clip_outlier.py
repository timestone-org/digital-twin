"""验证离群裁剪算子的定界范围、空值保留与参数往返契约。

参见 docs/MODELING_DESIGN.md §7.3。
"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    OperatorError,
    registry,
)
from platform_server.apps.modeling.operators.fitting import (
    PLAN_METHOD,
    PLAN_RANDOM_STATE,
    PLAN_TARGET,
    PLAN_TEST_RATIO,
)

KEY = "读数"  # 测试列名


def _frame(values: list[float | None]) -> Frame:
    """构造单列数值测试帧。Args: values。"""
    return Frame(
        columns=(FrameColumn(key=KEY, name=KEY, dtype="number"),),
        rows=tuple((value,) for value in values),
    )


def _built(**config: Any) -> Any:
    """构建并绑定运行时的离群裁剪算子。Args: config。"""
    operator, _ = registry.build("clip_outlier", config)
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    return operator


def _capped(value: float | None, ceiling: float) -> float:
    """断言值非空且被裁剪至上限以下。Args: value, ceiling。"""
    assert value is not None
    assert value < ceiling
    return value


def _values(frame: Frame) -> list[float | None]:
    """提取测试列的值列表。Args: frame。"""
    return [value for value in frame.values_of(KEY)]  # noqa: C416


def test_an_outlier_is_pulled_back_to_the_bound() -> None:
    """验证离群值被裁剪至上界且正常值保持不变。"""
    operator = _built(method="zscore", threshold=1.0)
    got = operator.run({"frame": _frame([10.0, 11.0, 12.0, 100.0])})["frame"]
    assert _values(got)[:3] == [10.0, 11.0, 12.0]
    _capped(_values(got)[3], 100.0)


def test_a_blank_stays_blank_through_clipping() -> None:
    """验证空值在离群裁剪后保持为 None。"""
    operator = _built(method="zscore", threshold=2.0)
    got = operator.run({"frame": _frame([1.0, 2.0, 3.0, None])})["frame"]
    assert _values(got)[3] is None


def test_the_iqr_method_uses_the_quartiles() -> None:
    """验证四分位距模式可将远端离群点裁剪至界内。"""
    operator = _built(method="iqr", threshold=1.5)
    rows = [1.0, 2.0, 3.0, 4.0, 5.0, 500.0]
    got = _values(operator.run({"frame": _frame(rows)})["frame"])
    assert got[:5] == rows[:5]
    _capped(got[-1], 500.0)


def test_the_bounds_come_only_from_the_training_rows() -> None:
    """验证裁剪上下界仅基于训练集行计算。"""
    plan = {
        PLAN_TARGET: "",
        PLAN_METHOD: "time_order",
        PLAN_TEST_RATIO: 0.5,
        PLAN_RANDOM_STATE: 0,
    }
    operator, _ = registry.build("clip_outlier", {"threshold": 1.0})
    operator.bind_runtime(tz_offset_minutes=0, split_plan=plan)
    operator.run({"frame": _frame([1.0, 2.0, 3.0, 4.0, 900.0, 901.0])})
    bound = (operator.dump_fitted() or {})[KEY]
    assert bound["high"] < 100.0


def test_the_fitted_bounds_round_trip() -> None:
    """验证拟合得到的上下界参数支持完整导出与重新加载。"""
    trained = _built(threshold=2.0)
    trained.run({"frame": _frame([1.0, 2.0, 3.0, 4.0, 5.0])})
    dumped = trained.dump_fitted() or {}
    loaded = _built(threshold=2.0)
    loaded.load_fitted(dumped)
    assert loaded.dump_fitted() == dumped


def test_a_column_that_cannot_be_bounded_is_refused_by_default() -> None:
    """验证样本不足无法定界时默认抛出算子错误。"""
    with pytest.raises(OperatorError, match="定不出上下界"):
        _built(threshold=2.0).run({"frame": _frame([1.0, None])})


def test_that_column_can_be_waved_through_instead() -> None:
    """验证 skip 模式下无法定界的列原样放行且不记录参数。"""
    operator = _built(threshold=2.0, on_no_bound="skip")
    got = operator.run({"frame": _frame([1.0, None])})["frame"]
    assert _values(got) == [1.0, None]
    assert operator.dump_fitted() == {}


def test_reloading_the_bounds_clips_the_same_way() -> None:
    """验证加载已拟合上下界后推理输入按该界裁剪。"""
    trained = _built(threshold=1.0)
    trained.run({"frame": _frame([10.0, 11.0, 12.0])})
    served = _built(threshold=1.0)
    served.load_fitted(trained.dump_fitted() or {})
    bound = (trained.dump_fitted() or {})[KEY]
    got = _values(served.run({"frame": _frame([999.0])})["frame"])
    assert got[0] == pytest.approx(bound["high"])


def test_bounds_that_are_the_wrong_way_round_are_refused() -> None:
    """验证下界大于上界的非法参数在加载时被拒绝。"""
    with pytest.raises(OperatorError, match="下界"):
        _built(threshold=1.0).load_fitted({KEY: {"low": 9.0, "high": 1.0}})

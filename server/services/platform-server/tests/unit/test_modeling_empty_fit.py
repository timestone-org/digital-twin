"""验证跳过策略下的空拟合预处理步骤不重拟合且可正常发布。"""

import pytest

from platform_server.apps.modeling.operators import Frame, FrameColumn, registry
from platform_server.apps.modeling.services.serving import compile_model
from unit.test_modeling_tabular_serving import published


def _frame() -> Frame:
    """构造两行单列数值测试帧。"""
    return Frame(
        columns=(FrameColumn(key="温度", name="温度", dtype="number"),),
        rows=((10.0,), (30.0,)),
    )


def test_a_loaded_empty_standardize_does_not_refit() -> None:
    """验证已加载空拟合状态的标准化算子保持输入值不变。"""
    operator, _ = registry.build("standardize", {"on_constant_column": "skip"})
    operator.load_fitted({})
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    produced = operator.run({"frame": _frame()})["frame"]
    assert isinstance(produced, Frame)
    assert produced.values_of("温度") == [10.0, 30.0]


async def test_a_default_one_hot_step_is_publishable() -> None:
    """验证默认空编码配置的独热步骤可成功发布并执行预测。"""
    verdict = await published("one_hot", {})
    assert verdict.is_servable, verdict.reason
    assert compile_model(verdict.serving).predict([25.0, 430.0]) == (
        pytest.approx(1345.0)
    )

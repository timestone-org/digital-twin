"""默认选列的拟合算子跳过目标角色列测试。"""

from platform_server.apps.modeling.operators import Frame, FrameColumn, registry
from platform_server.apps.modeling.operators.frame import (
    ROLE_FEATURE,
    ROLE_TARGET,
)


def test_standardize_leaves_a_target_role_column_alone() -> None:
    """验证未指定列名时标准化跳过目标角色列。"""
    frame = Frame(
        columns=(
            FrameColumn(
                key="温度", name="温度", dtype="number", role=ROLE_FEATURE
            ),
            FrameColumn(
                key="能耗", name="能耗", dtype="number", role=ROLE_TARGET
            ),
        ),
        rows=((10.0, 100.0), (30.0, 300.0)),
    )
    operator, _ = registry.build("standardize", {})
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    produced = operator.run({"frame": frame})["frame"]
    assert isinstance(produced, Frame)
    assert produced.values_of("能耗") == [100.0, 300.0]

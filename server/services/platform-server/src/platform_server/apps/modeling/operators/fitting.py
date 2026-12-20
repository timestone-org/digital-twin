"""为带拟合算子提供训练样本子集提取与拟合列选择能力。"""

from typing import Any

from platform_server.apps.modeling.operators.frame import (
    ROLE_TARGET,
    Frame,
    numeric_keys,
    select_rows,
    split_row_indices,
)

PLAN_TARGET = "target_column"  # 切分计划目标列键名
PLAN_METHOD = "method"  # 切分计划方式键名
PLAN_TEST_RATIO = "test_ratio"  # 切分计划测试比例键名
PLAN_RANDOM_STATE = "random_state"  # 切分计划随机种子键名


def training_frame(frame: Frame, split_plan: dict[str, Any] | None) -> Frame:
    """按切分计划提取用于拟合的训练样本子集。Args: frame, split_plan。"""
    if split_plan is None:
        return frame
    train, _ = split_row_indices(
        frame.row_count,
        method=str(split_plan[PLAN_METHOD]),
        test_ratio=float(split_plan[PLAN_TEST_RATIO]),
        random_state=int(split_plan[PLAN_RANDOM_STATE]),
    )
    return select_rows(frame, sorted(train))


def fit_columns(
    frame: Frame, configured: list[str], split_plan: dict[str, Any] | None
) -> tuple[str, ...]:
    """确定待拟合的特征列并排除目标列。Args: frame, configured, split_plan。"""
    if configured:
        target = None if split_plan is None else split_plan.get(PLAN_TARGET)
        return tuple(
            dict.fromkeys(
                key
                for key in configured
                if key != target and frame.column_of(key).role != ROLE_TARGET
            )
        )
    return non_target_numeric_keys(frame, split_plan)


def non_target_numeric_keys(
    frame: Frame, split_plan: dict[str, Any] | None
) -> tuple[str, ...]:
    """返回排除目标列后的全部数值列名。Args: frame, split_plan。"""
    target = None if split_plan is None else split_plan.get(PLAN_TARGET)
    return tuple(
        key
        for key in numeric_keys(frame)
        if key != target and frame.column_of(key).role != ROLE_TARGET
    )

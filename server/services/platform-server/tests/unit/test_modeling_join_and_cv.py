"""验证多台账按时刻对齐与交叉验证的对外契约。"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    MetricsPayload,
    OperatorError,
    registry,
)
from platform_server.apps.modeling.operators.frame import (
    ROLE_FEATURE,
    ROLE_TARGET,
)
from platform_server.apps.modeling.operators.payloads import ModelPayload

LEFT_KEY = "温度"  # 左侧台账测试列名
RIGHT_KEY = "湿度"  # 右侧台账测试列名
TARGET = "能耗"  # 交叉验证目标列名
SECOND = 1000  # 每秒对应的毫秒数


def _sided(key: str, values: list[float], moments: list[int]) -> Frame:
    """一列数值 + 时间索引。

    Args: key, values, moments。
    """
    return Frame(
        columns=(FrameColumn(key=key, name=key, dtype="number"),),
        rows=tuple((value,) for value in values),
        index=tuple(moments),
    )


def _joined(left: Frame, right: Frame, **config: Any) -> Frame:
    """执行台账对齐并返回输出帧。

    Args: left, right, config。
    """
    operator, _ = registry.build(
        "ledger_join", {"right_prefix": "右_", **config}
    )
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    produced = operator.run({"left": left, "right": right})["frame"]
    assert isinstance(produced, Frame)
    return produced


def test_rows_align_by_moment_not_by_position() -> None:
    """验证台账按时刻就近对齐而非按行号拼接。"""
    left = _sided(LEFT_KEY, [1.0, 2.0], [0, 10 * SECOND])
    right = _sided(RIGHT_KEY, [90.0, 80.0], [10 * SECOND, 0])
    got = _joined(left, right, tolerance_ms=SECOND)
    assert got.values_of(f"右_{RIGHT_KEY}") == [80.0, 90.0]


def test_a_row_outside_the_tolerance_is_dropped_by_default() -> None:
    """验证内连接时超出容差的行被丢弃。"""
    left = _sided(LEFT_KEY, [1.0, 2.0], [0, 10 * SECOND])
    right = _sided(RIGHT_KEY, [90.0], [0])
    got = _joined(left, right, tolerance_ms=SECOND, how="inner")
    assert got.row_count == 1


def test_it_can_keep_the_left_row_with_blanks_instead() -> None:
    """验证左连接保留未匹配的左行并将右侧置为空值。"""
    left = _sided(LEFT_KEY, [1.0, 2.0], [0, 10 * SECOND])
    right = _sided(RIGHT_KEY, [90.0], [0])
    got = _joined(left, right, tolerance_ms=SECOND, how="left")
    assert got.values_of(f"右_{RIGHT_KEY}") == [90.0, None]


def test_the_right_side_columns_are_prefixed() -> None:
    """验证右侧列添加前缀且列声明与运行结果一致。"""
    left = _sided(LEFT_KEY, [1.0], [0])
    right = _sided(RIGHT_KEY, [90.0], [0])
    got = _joined(left, right)
    assert got.keys == (LEFT_KEY, f"右_{RIGHT_KEY}")

    operator = registry.get("ledger_join")
    declared = operator.describe_columns(
        operator.CONFIG_MODEL(right_prefix="右_"),
        {"left": (LEFT_KEY,), "right": (RIGHT_KEY,)},
    )
    assert declared["frame"] == got.keys


def test_a_prefix_that_still_clashes_is_refused() -> None:
    """验证添加前缀后仍存在重名列时报错拒绝。"""
    left = _sided(f"右_{RIGHT_KEY}", [1.0], [0])
    right = _sided(RIGHT_KEY, [90.0], [0])
    with pytest.raises(OperatorError, match="撞名"):
        _joined(left, right)


def test_the_prefix_defaults_to_blank() -> None:
    """验证右侧列名前缀默认为空字符串。"""
    operator = registry.get("ledger_join")
    config = operator.CONFIG_MODEL()
    assert config.model_dump()["right_prefix"] == ""
    declared = operator.describe_columns(
        config, {"left": (LEFT_KEY,), "right": (RIGHT_KEY,)}
    )
    assert declared["frame"] == (LEFT_KEY, RIGHT_KEY)


def test_a_blank_prefix_keeps_the_right_side_names() -> None:
    """验证前缀为空时保留右侧原始列名与显示名。"""
    left = _sided(LEFT_KEY, [1.0], [0])
    right = _sided(RIGHT_KEY, [90.0], [0])
    got = _joined(left, right, right_prefix="")
    assert got.keys == (LEFT_KEY, RIGHT_KEY)
    assert [column.name for column in got.columns] == [LEFT_KEY, RIGHT_KEY]
    assert got.values_of(RIGHT_KEY) == [90.0]


def test_a_blank_prefix_with_a_shared_name_is_refused() -> None:
    """验证前缀为空且存在同名列时报错拒绝。"""
    left = _sided(LEFT_KEY, [1.0], [0])
    right = _sided(LEFT_KEY, [90.0], [0])
    with pytest.raises(OperatorError, match="请填写右侧列名前缀"):
        _joined(left, right, right_prefix="")


def test_a_shared_name_cannot_be_declared() -> None:
    """验证存在同名列且无前缀时无法推导输出列。"""
    operator = registry.get("ledger_join")
    declared = operator.describe_columns(
        operator.CONFIG_MODEL(),
        {"left": (LEFT_KEY,), "right": (LEFT_KEY,)},
    )
    assert declared == {"frame": None}


def test_nothing_matching_is_an_error_not_an_empty_frame() -> None:
    """验证无任何匹配行时报错而非返回空帧。"""
    left = _sided(LEFT_KEY, [1.0], [0])
    right = _sided(RIGHT_KEY, [90.0], [999 * SECOND])
    with pytest.raises(OperatorError, match="对不上"):
        _joined(left, right, tolerance_ms=SECOND, how="inner")


def _training(rows: int = 40) -> Frame:
    """一列特征、一列严格线性的目标。

    Args: rows。
    """
    return Frame(
        columns=(
            FrameColumn(
                key=LEFT_KEY, name=LEFT_KEY, dtype="number", role=ROLE_FEATURE
            ),
            FrameColumn(
                key=TARGET, name=TARGET, dtype="number", role=ROLE_TARGET
            ),
        ),
        rows=tuple(
            (float(index), float(index) * 2.0 + 1.0) for index in range(rows)
        ),
    )


def _model_of(frame: Frame) -> ModelPayload:
    """基于给定数据帧训练线性回归模型载荷。

    Args: frame。
    """
    operator, _ = registry.build("linear_regression", {})
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    payload = operator.run({"train": frame, "test": frame})["model"]
    assert isinstance(payload, ModelPayload)
    return payload


def _validated(frame: Frame, **config: Any) -> MetricsPayload:
    """基于给定数据帧执行交叉验证并返回指标载荷。

    Args: frame, config。
    """
    operator, _ = registry.build("cross_validate", config)
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    payload = operator.run({"model": _model_of(frame), "frame": frame})[
        "metrics"
    ]
    assert isinstance(payload, MetricsPayload)
    return payload


def test_a_clean_relation_scores_well_on_every_fold() -> None:
    """验证线性数据在各折交叉验证上均取得高分且波动极小。"""
    got = _validated(_training(), folds=4)
    mean = got.metrics["score_mean"]
    std = got.metrics["score_std"]
    assert mean is not None
    assert std is not None
    assert mean > 0.99
    assert std < 0.01


def test_forward_chaining_leaves_out_the_first_block() -> None:
    """验证前向链式交叉验证输出的折数比设定值少一。"""
    got = _validated(_training(), folds=4, method="forward_chain")
    assert got.metrics["folds"] == pytest.approx(3.0)


def test_plain_kfold_uses_every_block_as_a_test_set() -> None:
    """验证等分 K 折交叉验证输出完整折数。"""
    got = _validated(_training(), folds=4, method="kfold")
    assert got.metrics["folds"] == pytest.approx(4.0)


def test_too_few_rows_for_the_folds_is_refused() -> None:
    """验证样本行数不足以切分指定折数时报错拒绝。"""
    with pytest.raises(OperatorError, match="切不出"):
        _validated(_training(rows=3), folds=10)


def test_the_worst_fold_is_reported_too() -> None:
    """验证交叉验证结果单独上报最差折得分且不高于均值。"""
    got = _validated(_training(), folds=4)
    worst = got.metrics["score_worst"]
    mean = got.metrics["score_mean"]
    assert worst is not None
    assert mean is not None
    assert worst <= mean


def test_the_right_side_display_names_are_prefixed_too() -> None:
    """验证同名列对齐时右侧显示名同步添加前缀。"""
    left = _sided(LEFT_KEY, [1.0], [0])
    right = _sided(LEFT_KEY, [90.0], [0])
    got = _joined(left, right, tolerance_ms=SECOND)
    assert [column.name for column in got.columns] == [
        LEFT_KEY,
        f"右_{LEFT_KEY}",
    ]


def test_a_frame_with_other_features_than_the_model_is_refused() -> None:
    """验证输入帧特征列与模型不一致时报错拒绝。"""
    frame = _training()
    wider = Frame(
        columns=(
            *frame.columns,
            FrameColumn(key="多余", name="多余", dtype="number"),
        ),
        rows=tuple((*row, 0.0) for row in frame.rows),
    )
    operator, _ = registry.build("cross_validate", {"folds": 4})
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    with pytest.raises(OperatorError, match="多余"):
        operator.run({"model": _model_of(frame), "frame": wider})

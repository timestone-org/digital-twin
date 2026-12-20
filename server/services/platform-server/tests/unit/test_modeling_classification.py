"""验证二分类逻辑回归、分类评估指标与混淆矩阵契约。"""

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

FEATURE = "温度"  # 特征列名
TARGET = "报警"  # 目标列名
SCORED_TRUE = "y_true"  # 真实标签列名
SCORED_PRED = "y_pred"  # 预测标签列名


def _training(rows: list[tuple[float, float]]) -> Frame:
    """构造单特征二分类训练帧。Args: rows。"""
    return Frame(
        columns=(
            FrameColumn(
                key=FEATURE, name=FEATURE, dtype="number", role=ROLE_FEATURE
            ),
            FrameColumn(
                key=TARGET, name=TARGET, dtype="number", role=ROLE_TARGET
            ),
        ),
        rows=tuple(rows),
    )


def _scored(rows: list[tuple[float, float]]) -> Frame:
    """构造包含真实与预测标签的打分帧。Args: rows。"""
    return Frame(
        columns=(
            FrameColumn(key=SCORED_TRUE, name="真实", dtype="number"),
            FrameColumn(key=SCORED_PRED, name="预测", dtype="number"),
        ),
        rows=tuple(rows),
    )


def _fitted_logit(rows: list[tuple[float, float]]) -> Any:
    """在指定样本上拟合逻辑回归算子。Args: rows。"""
    operator, _ = registry.build("logistic_regression", {})
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    frame = _training(rows)
    operator.run({"train": frame, "test": frame})
    return operator


def _metrics(scored: Frame, **config: Any) -> MetricsPayload:
    """执行分类评估并返回指标载荷。Args: scored, config。"""
    operator, _ = registry.build("classification_metrics", config)
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    payload = operator.run({"scored": scored})["metrics"]
    assert isinstance(payload, MetricsPayload)
    return payload


SEPARABLE = [  # 线性可分二分类测试样本
    (1.0, 0.0),
    (2.0, 0.0),
    (3.0, 0.0),
    (8.0, 1.0),
    (9.0, 1.0),
    (10.0, 1.0),
]


def test_a_separable_set_is_classified_perfectly() -> None:
    """验证线性可分数据集中分类预测完全匹配真实标签。"""
    operator = _fitted_logit(SEPARABLE)
    got = operator.predict_rows(_training(SEPARABLE))
    assert got == [0.0, 0.0, 0.0, 1.0, 1.0, 1.0]


def test_the_model_reports_the_classification_task() -> None:
    """验证模型产物声明分类任务与 JSON 服务通道。"""
    operator = _fitted_logit(SEPARABLE)
    payload = operator.run(
        {"train": _training(SEPARABLE), "test": _training(SEPARABLE)}
    )["model"]
    assert payload.task == "classification"
    assert payload.serving_channel == "json"


def test_the_fitted_params_round_trip_and_predict_the_same() -> None:
    """验证拟合参数往返加载后预测结果保持一致。"""
    trained = _fitted_logit(SEPARABLE)
    served, _ = registry.build("logistic_regression", {})
    served.bind_runtime(tz_offset_minutes=0, split_plan=None)
    served.load_fitted(trained.dump_fitted() or {})
    frame = _training(SEPARABLE)
    assert served.predict_rows(frame) == trained.predict_rows(frame)


def test_labels_other_than_zero_and_one_survive() -> None:
    """验证非零一数值类别标签在预测输出中得以保留。"""
    rows = [(1.0, 3.0), (2.0, 3.0), (9.0, 7.0), (10.0, 7.0)]
    got = _fitted_logit(rows).predict_rows(_training(rows))
    assert set(got) == {3.0, 7.0}


def test_three_classes_are_refused_with_a_readable_reason() -> None:
    """验证超过两个类别的训练数据被拒绝并给出提示。"""
    rows = [(1.0, 0.0), (2.0, 1.0), (3.0, 2.0)]
    with pytest.raises(OperatorError, match="只做两类"):
        _fitted_logit(rows)


def test_the_scores_are_hand_checkable() -> None:
    """验证准确率、精确率、召回率与 F1 与人工计算一致。"""
    payload = _metrics(
        _scored([(1.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0), (0.0, 1.0)])
    )
    assert payload.metrics["accuracy"] == pytest.approx(0.6)
    assert payload.metrics["precision"] == pytest.approx(2 / 3)
    assert payload.metrics["recall"] == pytest.approx(2 / 3)
    assert payload.metrics["f1"] == pytest.approx(2 / 3)


def test_a_metric_without_a_denominator_is_null_not_zero() -> None:
    """验证分母为零的精确率与 F1 返回 None 而非零。"""
    payload = _metrics(_scored([(1.0, 0.0), (1.0, 0.0)]))
    assert payload.metrics["precision"] is None
    assert payload.metrics["f1"] is None
    assert payload.metrics["recall"] == pytest.approx(0.0)


def test_the_confusion_matrix_counts_every_row_once() -> None:
    """验证混淆矩阵按类别升序排列且总计等于样本行数。"""
    payload = _metrics(
        _scored([(0.0, 0.0), (0.0, 1.0), (1.0, 1.0), (1.0, 1.0)])
    )
    assert payload.labels == ("0", "1")
    assert payload.matrix == ((1, 1), (0, 2))
    assert sum(sum(row) for row in payload.matrix) == 4


def test_the_positive_class_can_be_the_other_one() -> None:
    """验证切换正类配置后指标按指定正类计算。"""
    scored = _scored([(0.0, 0.0), (0.0, 1.0), (1.0, 1.0)])
    assert _metrics(scored, positive_label=0.0).metrics[
        "recall"
    ] == pytest.approx(0.5)
    assert _metrics(scored, positive_label=1.0).metrics[
        "recall"
    ] == pytest.approx(1.0)

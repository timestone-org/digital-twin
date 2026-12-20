"""监督评估的样本标识取自真实留出时段和指标口径。"""

import re
from dataclasses import replace

import pytest

from platform_server.apps.modeling.operators.evaluate import (
    ClassificationMetrics,
    ClassificationMetricsConfig,
    RegressionMetrics,
    RegressionMetricsConfig,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    Frame,
    FrameColumn,
    Provenance,
    with_column_values,
)
from platform_server.apps.modeling.operators.model import (
    SCORED_TRUE,
    TASK_CLASSIFICATION,
    TASK_REGRESSION,
    scored_frame,
)
from platform_server.apps.modeling.operators.payloads import MetricsPayload
from platform_server.apps.modeling.operators.postprocess import (
    ClampPrediction,
    ClampPredictionConfig,
)
from platform_server.apps.modeling.services.preview import summarize


def _frame(index: tuple[int, ...] | None, values: tuple[float, ...]) -> Frame:
    """构造单目标列测试数据帧。Args: index, values。"""
    return Frame(
        columns=(FrameColumn("target", "功率", DTYPE_NUMBER, unit="kW"),),
        rows=tuple((value,) for value in values),
        index=index,
        provenance=Provenance(table_codes=("power",)),
    )


def _scores(
    test: Frame, predictions: list[float], task: str = TASK_REGRESSION
) -> Frame:
    """基于测试帧与预测值生成打分帧。Args: test, predictions, task。"""
    return scored_frame(
        test,
        "target",
        predictions,
        train=_frame((10, 20), (1.0, 2.0)),
        task=task,
    )


def _regression(scored: Frame) -> MetricsPayload:
    """运行回归评估并返回指标负载。Args: scored。"""
    result = RegressionMetrics(RegressionMetricsConfig()).run(
        {"scored": scored}
    )["metrics"]
    assert isinstance(result, MetricsPayload)
    return result


def _classification(scored: Frame, positive_label: float) -> MetricsPayload:
    """运行分类评估并返回指标负载。Args: scored, positive_label。"""
    result = ClassificationMetrics(
        ClassificationMetricsConfig(positive_label=positive_label)
    ).run({"scored": scored})["metrics"]
    assert isinstance(result, MetricsPayload)
    return result


def test_predictions_and_postprocess_keep_fingerprint_of_same_holdout() -> None:
    """验证相同留出集经不同预测与后处理后保持一致的样本指纹。"""
    test = _frame((30, 40), (2.0, 4.0))
    old = _regression(_scores(test, [1.0, 5.0]))
    clamp = ClampPrediction(ClampPredictionConfig(upper=4))
    predicted = clamp.run({"scored": _scores(test, [2.0, 6.0])})["scored"]
    assert isinstance(predicted, Frame)
    new = _regression(predicted)
    assert old.metrics["mae"] == 1.0
    assert new.metrics["mae"] == 0.0
    assert old.evaluation_sample_key is not None
    assert re.fullmatch(r"[0-9a-f]{64}", old.evaluation_sample_key)
    assert new.evaluation_sample_key == old.evaluation_sample_key
    assert new.evaluation_sample_rows == 2
    preview = summarize(new)
    assert preview["evaluation_sample_key"] == new.evaluation_sample_key
    assert preview["evaluation_sample_rows"] == 2


@pytest.mark.parametrize("index", [(20, 40), (30, 30), (40, 30), None])
def test_overlapping_or_uncertain_timestamps_keep_metrics_without_proof(
    index: tuple[int, ...] | None,
) -> None:
    """验证重叠或异常时间戳仍输出指标但不生成样本指纹。Args: index。"""
    payload = _regression(_scores(_frame(index, (2.0, 4.0)), [1.0, 5.0]))
    assert payload.metrics["mae"] == 1.0
    assert "evaluation_sample_key" not in summarize(payload)
    assert summarize(payload)["evaluation_sample_rows"] == 2


def test_dates_target_and_scored_truth_must_match() -> None:
    """验证样本指纹随日期、目标值或被篡改的真实值列变化。"""
    test = _frame((30, 40), (2.0, 4.0))
    scored = _scores(test, [1.0, 5.0])
    original = _regression(scored).evaluation_sample_key
    other_rows = _regression(
        _scores(replace(test, index=(30, 50)), [1.0, 5.0])
    ).evaluation_sample_key
    other_truth = _regression(
        _scores(_frame((30, 40), (1.0, 4.0)), [1.0, 5.0])
    ).evaluation_sample_key
    assert original is not None
    assert other_rows is not None
    assert other_truth is not None
    assert len({original, other_rows, other_truth}) == 3
    mutated = with_column_values(scored, SCORED_TRUE, [3.0, 5.0])
    assert _regression(mutated).evaluation_sample_key is None


def test_classification_positive_label_is_part_of_comparison_proof() -> None:
    """验证分类正类标签与任务类型均纳入样本指纹。"""
    scored = _scores(
        _frame((30, 40), (0.0, 1.0)), [0.0, 0.0], TASK_CLASSIFICATION
    )
    first = _classification(scored, 1.0)
    second = _classification(scored, 0.0)
    assert first.evaluation_sample_key is not None
    assert second.evaluation_sample_key is not None
    assert first.evaluation_sample_key != second.evaluation_sample_key
    assert _regression(scored).evaluation_sample_key is None


def test_same_values_under_different_target_keys_do_not_match() -> None:
    """验证数值相同但目标列键不同时生成不同的样本指纹。"""
    first = _regression(_scores(_frame((30, 40), (2.0, 4.0)), [2.0, 4.0]))
    other_column = FrameColumn("other", "另一个目标", DTYPE_NUMBER, unit="kW")
    train = replace(_frame((10, 20), (1.0, 2.0)), columns=(other_column,))
    test = replace(_frame((30, 40), (2.0, 4.0)), columns=(other_column,))
    second = _regression(
        scored_frame(
            test, "other", [2.0, 4.0], train=train, task=TASK_REGRESSION
        )
    )
    assert first.metrics == second.metrics
    assert first.evaluation_sample_key is not None
    assert second.evaluation_sample_key is not None
    assert first.evaluation_sample_key != second.evaluation_sample_key

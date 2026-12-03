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
    return Frame(
        columns=(FrameColumn("target", "功率", DTYPE_NUMBER, unit="kW"),),
        rows=tuple((value,) for value in values),
        index=index,
        provenance=Provenance(table_codes=("power",)),
    )


def _scores(
    test: Frame, predictions: list[float], task: str = TASK_REGRESSION
) -> Frame:
    return scored_frame(
        test,
        "target",
        predictions,
        train=_frame((10, 20), (1.0, 2.0)),
        task=task,
    )


def _regression(scored: Frame) -> MetricsPayload:
    result = RegressionMetrics(RegressionMetricsConfig()).run(
        {"scored": scored}
    )["metrics"]
    assert isinstance(result, MetricsPayload)
    return result


def _classification(scored: Frame, positive_label: float) -> MetricsPayload:
    result = ClassificationMetrics(
        ClassificationMetricsConfig(positive_label=positive_label)
    ).run({"scored": scored})["metrics"]
    assert isinstance(result, MetricsPayload)
    return result


def test_predictions_and_postprocess_keep_fingerprint_of_same_holdout() -> None:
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
    payload = _regression(_scores(_frame(index, (2.0, 4.0)), [1.0, 5.0]))
    assert payload.metrics["mae"] == 1.0
    assert "evaluation_sample_key" not in summarize(payload)
    assert summarize(payload)["evaluation_sample_rows"] == 2


def test_dates_target_and_scored_truth_must_match() -> None:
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

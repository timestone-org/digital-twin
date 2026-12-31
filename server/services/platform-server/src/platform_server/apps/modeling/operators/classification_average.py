"""提供分类评估的宏平均与加权平均指标计算能力。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

AverageMode = Literal["macro", "weighted"]
METRIC_KEYS = ("precision", "recall", "f1")  # 分类汇总指标键名


@dataclass
class _Counts:
    """记录单个类别的真实数、预测数与命中数。"""

    actual: int = 0
    predicted: int = 0
    true_positive: int = 0


@dataclass(frozen=True)
class _Scores:
    """记录单个类别的指标值与样本权重。"""

    values: tuple[float | None, float | None, float | None]
    support: int


def classification_averages(
    truth: Sequence[float], predicted: Sequence[float], mode: AverageMode
) -> dict[str, float | None]:
    """计算准确率、指定口径主指标及宏/加权汇总指标。

    Args: truth, predicted, mode。
    """
    counts = _counts_of(truth, predicted)
    scores = [
        _Scores(
            values=(
                _ratio(item.true_positive, item.predicted),
                _ratio(item.true_positive, item.actual),
                _ratio(2 * item.true_positive, item.actual + item.predicted),
            ),
            support=item.actual,
        )
        for item in counts.values()
    ]
    summaries = {
        f"{key}_{average}": _mean(scores, index, average)
        for average in ("macro", "weighted")
        for index, key in enumerate(METRIC_KEYS)
    }
    return {
        "accuracy": _ratio(
            sum(item.true_positive for item in counts.values()), len(truth)
        ),
        **{key: summaries[f"{key}_{mode}"] for key in METRIC_KEYS},
        **summaries,
    }


def _counts_of(
    truth: Sequence[float], predicted: Sequence[float]
) -> dict[float, _Counts]:
    """统计各类别的真实样本数、预测数与真阳性数。Args: truth, predicted。"""
    counts = {label: _Counts() for label in sorted({*truth, *predicted})}
    for actual, guess in zip(truth, predicted, strict=True):
        counts[actual].actual += 1
        counts[guess].predicted += 1
        if actual == guess:
            counts[actual].true_positive += 1
    return counts


def _mean(scores: Sequence[_Scores], index: int, mode: str) -> float | None:
    """按指定汇总方式计算有效类别指标的均值。Args: scores, index, mode。"""
    terms = [
        (item.values[index], 1 if mode == "macro" else item.support)
        for item in scores
        if item.values[index] is not None
    ]
    denominator = sum(weight for _, weight in terms)
    if denominator == 0:
        return None
    return (
        sum(value * weight for value, weight in terms if value is not None)
        / denominator
    )


def _ratio(numerator: int, denominator: int) -> float | None:
    """计算安全比值，分母为零时返回 None。Args: numerator, denominator。"""
    return None if denominator == 0 else numerator / denominator

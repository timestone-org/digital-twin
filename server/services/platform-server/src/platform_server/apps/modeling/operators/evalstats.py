"""评估报告统计计算工具，提供分位数、抽样、最差行与折布局数据。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from statistics import NormalDist
from typing import Any

from platform_server.apps.modeling.operators.reporting import (
    MAX_ITEMS,
    MAX_SEGMENTS,
)
from platform_server.apps.modeling.operators.steps import moment_text

QUANTILES: tuple[tuple[float, str], ...] = (  # 残差分位数档位定义
    (0.05, "5% 分位"),
    (0.25, "下四分位"),
    (0.5, "中位数"),
    (0.75, "上四分位"),
    (0.95, "95% 分位"),
)
QQ_POINTS = 51  # QQ 图等距分位点数
WORST_ROWS = 20  # 误差最大明细展示行数
DRIFT_BUCKETS = 60  # 残差随时间分格数
MIN_POINTS = 2  # 计算离散度与曲线所需最少点数
_ZERO = 0.0  # 零值判据


@dataclass(frozen=True)
class Scored:
    """打分结果及残差快照。"""

    truth: tuple[float, ...]
    predicted: tuple[float, ...]
    residuals: tuple[float, ...]
    #: 观测时刻序列，缺失时为空
    index: tuple[int, ...] | None = None


def scored_of(
    truth: Sequence[float],
    predicted: Sequence[float],
    index: Sequence[int] | None = None,
) -> Scored:
    """把真实值、预测值与时刻收成一包，顺带算好残差。

    Args: truth, predicted, index。
    """
    return Scored(
        truth=tuple(truth),
        predicted=tuple(predicted),
        residuals=tuple(
            actual - guess
            for actual, guess in zip(truth, predicted, strict=True)
        ),
        index=None if index is None else tuple(index),
    )


@dataclass(frozen=True)
class MetricSpec:
    """评估指标展示规格定义。"""

    key: str
    name: str
    unit: str = ""
    score_kind: str = ""


REGRESSION_METRICS: tuple[MetricSpec, ...] = (  # 回归评估指标规格
    MetricSpec("r2", "R²", "", "r2"),
    MetricSpec("rmse", "RMSE"),
    MetricSpec("mae", "MAE"),
    MetricSpec("mape", "MAPE", "%", "mape"),
    MetricSpec("max_error", "最大误差"),
)

CLASSIFICATION_METRICS: tuple[MetricSpec, ...] = (  # 分类评估指标规格
    MetricSpec("accuracy", "准确率", "", "accuracy"),
    MetricSpec("precision", "精确率", "", "precision"),
    MetricSpec("recall", "召回率", "", "recall"),
    MetricSpec("f1", "F1", "", "f1"),
)

RESIDUAL_METRICS: tuple[MetricSpec, ...] = (  # 残差统计指标规格
    MetricSpec("residual_mean", "偏均值"),
    MetricSpec("residual_std", "离散度"),
    MetricSpec("residual_p05", "5% 分位"),
    MetricSpec("residual_p95", "95% 分位"),
    MetricSpec("residual_max_abs", "最大绝对误差"),
)


def metric_items(
    specs: Sequence[MetricSpec], values: Mapping[str, float | None]
) -> list[dict[str, Any]]:
    """按指标规格构造展示项列表。Args: specs, values。"""
    return [
        {
            "name": spec.name,
            "key": spec.key,
            "value": values.get(spec.key),
            "unit": spec.unit,
            "score_kind": spec.score_kind,
        }
        for spec in specs[:MAX_ITEMS]
    ]


def quantile_at(ordered: Sequence[float], ratio: float) -> float:
    """计算有序序列指定比例的线性插值分位数。Args: ordered, ratio。"""
    position = ratio * (len(ordered) - 1)
    low = int(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def quantile_items(residuals: Sequence[float]) -> list[dict[str, Any]]:
    """残差的五档分位数加一个最大绝对误差。

    Args: residuals。
    """
    if not residuals:
        return []
    ordered = sorted(residuals)
    items: list[dict[str, Any]] = [
        {"name": name, "value": quantile_at(ordered, ratio), "ratio": ratio}
        for ratio, name in QUANTILES
    ]
    biggest = max(abs(value) for value in ordered)
    items.append({"name": "最大绝对误差", "value": biggest, "ratio": None})
    return items


def even_sample[T](values: Sequence[T], limit: int) -> tuple[T, ...]:
    """按上限等距抽样，不足上限时原样返回。Args: values, limit。"""
    if limit <= 0 or not values:
        return ()
    if len(values) <= limit:
        return tuple(values)
    last = len(values) - 1
    step = last / max(limit - 1, 1)
    return tuple(values[round(seat * step)] for seat in range(limit))


def worst_items(
    scored: Scored, limit: int = WORST_ROWS
) -> list[dict[str, Any]]:
    """误差最大的那几行，连时刻与两侧原值一起。

    Args: scored, limit。
    """
    seats = sorted(
        range(len(scored.truth)),
        key=lambda seat: -abs(scored.residuals[seat]),
    )
    return [
        {
            "name": _row_name(seat, scored.index),
            "value": scored.residuals[seat],
            "truth": scored.truth[seat],
            "predicted": scored.predicted[seat],
            "row": seat,
        }
        for seat in seats[: min(limit, MAX_ITEMS)]
    ]


def qq_items(
    residuals: Sequence[float], count: int = QQ_POINTS
) -> list[dict[str, Any]]:
    """生成实测残差与正态分位对照数据项。Args: residuals, count。"""
    ordered = sorted(residuals)
    deviation = deviation_of(ordered)
    if len(ordered) < MIN_POINTS or deviation is None or deviation <= _ZERO:
        return []
    normal = NormalDist(sum(ordered) / len(ordered), deviation)
    seats = max(MIN_POINTS, min(count, MAX_ITEMS))
    return [
        {
            "name": f"{(seat + 0.5) / seats:.3f}",
            "value": quantile_at(ordered, (seat + 0.5) / seats),
            "expected": normal.inv_cdf((seat + 0.5) / seats),
            "ratio": (seat + 0.5) / seats,
        }
        for seat in range(seats)
    ]


def drift_items(
    scored: Scored, buckets: int = DRIFT_BUCKETS
) -> list[dict[str, Any]]:
    """按时间等宽分格计算残差均值序列。Args: scored, buckets。"""
    index = scored.index
    if index is None or len(index) < MIN_POINTS:
        return []
    since = min(index)
    until = max(index)
    if until <= since:
        return []
    seats = max(1, min(buckets, MAX_ITEMS))
    width = (until - since) / seats
    sums = [0.0] * seats
    counts = [0] * seats
    for moment, value in zip(index, scored.residuals, strict=True):
        seat = max(0, min(seats - 1, int((moment - since) / width)))
        sums[seat] += value
        counts[seat] += 1
    return _drift_rows(since, width, sums, counts)


def fold_items(
    folds: Sequence[tuple[Sequence[int], Sequence[int]]],
) -> list[dict[str, Any]]:
    """生成各折训练与测试区间的范围描述项。Args: folds。"""
    return [
        {
            "name": f"第 {seat + 1} 折",
            "since": min(train),
            "until": max(train) + 1,
            "test_since": test[0],
            "test_until": test[-1] + 1,
            "train_rows": len(train),
            "test_rows": len(test),
        }
        for seat, (train, test) in enumerate(folds[:MAX_SEGMENTS])
    ]


def fold_score_items(scores: Sequence[float]) -> list[dict[str, Any]]:
    """生成逐折评分数据项。Args: scores。"""
    return [
        {"name": f"第 {seat + 1} 折", "value": value}
        for seat, value in enumerate(scores[:MAX_ITEMS])
    ]


def deviation_of(values: Sequence[float]) -> float | None:
    """总体标准差（除 n）；一个数都没有时给 `None`。

    Args: values。
    """
    if not values:
        return None
    mean = sum(values) / len(values)
    return (sum((value - mean) ** 2 for value in values) / len(values)) ** 0.5


def repeat_spread(values: Sequence[float]) -> float | None:
    """计算多次重复结果的标准差，不足两次时返回空。Args: values。"""
    return None if len(values) < MIN_POINTS else deviation_of(values)


def residual_marks(mean: float, deviation: float) -> list[dict[str, Any]]:
    """生成残差直方图的零点、均值与标准差参考线。Args: mean, deviation。"""
    marks: list[dict[str, Any]] = [
        {"at": _ZERO, "label": "零误差", "intent": "warning"},
        {"at": mean, "label": "偏均值", "intent": "info"},
    ]
    if deviation > _ZERO:
        marks.append({"at": mean - deviation, "label": "−1σ", "intent": "info"})
        marks.append({"at": mean + deviation, "label": "+1σ", "intent": "info"})
    return marks


def _drift_rows(
    since: int, width: float, sums: Sequence[float], counts: Sequence[int]
) -> list[dict[str, Any]]:
    """每一格的均值与行数；一行都没落进来的格不列。

    Args: since, width, sums, counts。
    """
    return [
        {
            "name": moment_text(int(since + width * seat)),
            "value": sums[seat] / counts[seat],
            "count": counts[seat],
            "since": int(since + width * seat),
            "until": int(since + width * (seat + 1)),
        }
        for seat in range(len(counts))
        if counts[seat] > 0
    ]


def _row_name(seat: int, index: Sequence[int] | None) -> str:
    """一行在明细里怎么称呼：有时刻就用时刻，没有就用行序。

    Args: seat, index。
    """
    if index is None or seat >= len(index):
        return f"第 {seat + 1} 行"
    return moment_text(index[seat])

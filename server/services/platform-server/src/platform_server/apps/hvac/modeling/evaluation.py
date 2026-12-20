"""基于折外预测计算总体及各服务组合的评估指标。"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime

SET_KEY_SEPARATOR = "+"  # 组合键分隔符


@dataclass(frozen=True)
class OofPrediction:
    """单条事件的折外预测区间与实际时长。"""

    started_at: datetime
    running_set: tuple[str, ...]
    actual_minutes: int
    p10: float
    p50: float
    p90: float
    fold: int


@dataclass(frozen=True)
class ErrorStats:
    """一组预测结果的误差与区间覆盖统计。"""

    count: int
    mae: float
    medae: float
    rmse: float
    coverage: float
    mean_width: float
    r2: float | None


@dataclass(frozen=True)
class MetricsBlock:
    """一组预测结果的总体、热行与命中率评估指标。"""

    count: int
    mae: float
    medae: float
    rmse: float
    coverage: float
    mean_width: float
    r2: float | None
    hot: ErrorStats | None
    zero_count: int
    zero_hit_rate: float | None
    hot_hit_rate: float | None


@dataclass(frozen=True)
class ModelMetrics:
    """总体及各服务组合的评估指标汇总。"""

    overall: MetricsBlock
    by_set: Mapping[str, MetricsBlock | None]


def set_key(running_set: Sequence[str]) -> str:
    """生成运行机组组合的稳定标识键。

    Args: running_set。
    """
    return SET_KEY_SEPARATOR.join(sorted(running_set))


def summarize(
    oof: Sequence[OofPrediction],
    serving_sets: Sequence[Sequence[str]],
) -> ModelMetrics:
    """汇总总体与各服务组合的评估指标，无样本组合返回 None。

    Args: oof, serving_sets。
    """
    grouped: dict[str, list[OofPrediction]] = {
        set_key(serving): [] for serving in serving_sets
    }
    for row in oof:
        found = grouped.get(set_key(row.running_set))
        if found is not None:
            found.append(row)
    return ModelMetrics(
        overall=_block(oof),
        by_set={
            key: _block(rows) if rows else None for key, rows in grouped.items()
        },
    )


def _stats(rows: Sequence[OofPrediction]) -> ErrorStats:
    """计算一组预测结果的误差与区间统计。

    Args: rows。
    """
    errors = sorted(abs(row.p50 - row.actual_minutes) for row in rows)
    inside = sum(1 for row in rows if row.p10 <= row.actual_minutes <= row.p90)
    return ErrorStats(
        count=len(rows),
        mae=sum(errors) / len(errors),
        medae=_median(errors),
        rmse=math.sqrt(sum(error**2 for error in errors) / len(errors)),
        coverage=inside / len(rows),
        mean_width=sum(row.p90 - row.p10 for row in rows) / len(rows),
        r2=_r_squared(rows),
    )


def _r_squared(rows: Sequence[OofPrediction]) -> float | None:
    """计算预测中位数相对实际值的决定系数，无离散度时返回 None。

    Args: rows。
    """
    mean_actual = sum(row.actual_minutes for row in rows) / len(rows)
    total = sum((row.actual_minutes - mean_actual) ** 2 for row in rows)
    if total == 0:
        return None
    residual = sum((row.p50 - row.actual_minutes) ** 2 for row in rows)
    return 1 - residual / total


def _block(rows: Sequence[OofPrediction]) -> MetricsBlock:
    """构建单组预测结果的完整评估指标块。

    Args: rows。
    """
    whole = _stats(rows)
    hot_rows = [row for row in rows if row.actual_minutes > 0]
    zero_rows = [row for row in rows if row.actual_minutes == 0]
    return MetricsBlock(
        count=whole.count,
        mae=whole.mae,
        medae=whole.medae,
        rmse=whole.rmse,
        coverage=whole.coverage,
        mean_width=whole.mean_width,
        r2=whole.r2,
        hot=_stats(hot_rows) if hot_rows else None,
        zero_count=len(zero_rows),
        zero_hit_rate=(
            sum(1 for row in zero_rows if row.p50 == 0) / len(zero_rows)
            if zero_rows
            else None
        ),
        hot_hit_rate=(
            sum(1 for row in hot_rows if row.p50 > 0) / len(hot_rows)
            if hot_rows
            else None
        ),
    )


def _median(ordered: Sequence[float]) -> float:
    """计算已升序排列序列的中位数。

    Args: ordered。
    """
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[middle]
    return (ordered[middle - 1] + ordered[middle]) / 2

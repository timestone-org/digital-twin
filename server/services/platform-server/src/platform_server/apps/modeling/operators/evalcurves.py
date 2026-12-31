"""二分类概率评估曲线与阈值网格计算。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from platform_server.apps.modeling.operators.evalstats import even_sample
from platform_server.apps.modeling.operators.reporting import MAX_ITEMS

GRID_POINTS = MAX_ITEMS - 1  # 阈值网格最大档数
CALIBRATION_BINS = 10  # 校准曲线等宽分箱数
SPARSE_BIN_ROWS = 10  # 校准分箱稀疏判定阈值
BINARY_CLASSES = 2  # 二分类类别数
MULTICLASS_NOTE = (  # 多分类缺少概率评估曲线的说明
    "多分类不产概率列，ROC / PR / 校准曲线与阈值网格都要二分类。"
    "下面四个指标是单一阈值上的一张切片"
)
NO_PROBABILITY_NOTE = (  # 缺少概率列时的说明
    "这份打分结果里没有可用的每行正类概率（y_proba 缺失、为空、超出 0~1，"
    "或缺少可确认的模型类目信息），"
    "ROC / PR / 校准曲线与阈值网格都画不出来。"
    "下面四个指标是单一阈值上的一张切片"
)
ONE_SIDED_NOTE = (  # 测试集仅含单一类别时的说明
    "测试集里只有一类（或正类一次都没出现），AUC 与 AP 都无定义，"
    "ROC 与 PR 曲线也画不出来"
)
PROBABILITY_NOTE = (  # 概率汇总指标口径说明
    "AUC = 全部不同概率值上按梯形法算的 ROC 下面积，0.5 等于瞎猜；"
    "AP = Σ（召回增量 × 该点精确率）"
)
ROC_NOTE = "横轴假正率、纵轴真正率；对角线是随机基准"  # ROC 曲线说明
# PR 曲线说明
PR_NOTE = "横轴召回率、纵轴精确率；基线是正类占比，类不平衡时它比 ROC 诚实"
CALIBRATION_NOTE = (  # 校准曲线说明
    "横轴平均预测概率、纵轴实际正类率；对角线是完美校准，"
    "箱里不足十行的点画空心，别照它下结论"
)
GRID_NOTE = (  # 阈值网格说明
    "每个阈值上的 TP / FP / TN / FN 与 F1；"
    "竖线按判成正类的最低概率反推；没有判正类时标出全判负类档，"
    "与这一份指标卡切在同一刀上"
)
_ZERO = 0.0  # 零值判据


@dataclass(frozen=True)
class ThresholdCount:
    """一个阈值上判对判错的四格。四格之和恒等于测试行数。"""

    threshold: float
    true_positive: int
    false_positive: int
    true_negative: int
    false_negative: int
    is_all_negative: bool = False


@dataclass(frozen=True)
class Curves:
    """二分类概率评估的阈值网格与汇总指标。"""

    grid: tuple[ThresholdCount, ...]
    positives: int
    negatives: int
    auc: float | None
    average_precision: float | None
    positive_rate: float | None


def threshold_counts(
    probabilities: Sequence[float], actual_positive: Sequence[bool]
) -> tuple[ThresholdCount, ...]:
    """按降序概率阈值统计四格混淆计数。Args: probabilities, actual_positive。"""
    ranked = sorted(
        zip(probabilities, actual_positive, strict=True),
        key=lambda pair: -pair[0],
    )
    positives = sum(1 for flag in actual_positive if flag)
    negatives = len(ranked) - positives
    made: list[ThresholdCount] = []
    seat = 0
    hit = 0
    miss = 0
    for threshold in sorted(set(probabilities), reverse=True):
        while seat < len(ranked) and ranked[seat][0] >= threshold:
            if ranked[seat][1]:
                hit += 1
            else:
                miss += 1
            seat += 1
        made.append(
            ThresholdCount(
                threshold, hit, miss, negatives - miss, positives - hit
            )
        )
    return tuple(made)


def curves_of(
    probabilities: Sequence[float],
    actual_positive: Sequence[bool],
    limit: int = GRID_POINTS,
    keep: float | None = None,
) -> Curves:
    """计算阈值网格、AUC、AP 与正类占比。

    Args: probabilities, actual_positive, limit, keep。
    """
    full = threshold_counts(probabilities, actual_positive)
    positives = sum(1 for flag in actual_positive if flag)
    negatives = len(actual_positive) - positives
    if full and keep is not None and keep > full[0].threshold:
        full = (
            ThresholdCount(keep, 0, 0, negatives, positives, True),
            *full,
        )
    both = positives > 0 and negatives > 0
    return Curves(
        grid=_sampled(full, limit, keep),
        positives=positives,
        negatives=negatives,
        auc=_auc_of(full, positives, negatives) if both else None,
        average_precision=(
            _average_precision(full, positives) if both else None
        ),
        positive_rate=(
            None if not actual_positive else positives / len(actual_positive)
        ),
    )


def _sampled(
    full: Sequence[ThresholdCount], limit: int, keep: float | None
) -> tuple[ThresholdCount, ...]:
    """等距抽取阈值档位并保留指定阈值。Args: full, limit, keep。"""
    picked = even_sample(tuple(full), limit)
    if keep is None or not picked:
        return picked
    if any(count.threshold == keep for count in picked):
        return picked
    wanted = next((count for count in full if count.threshold == keep), None)
    if wanted is None:
        return picked
    crowded = min(picked, key=lambda count: abs(count.threshold - keep))
    kept = [count for count in picked if count is not crowded]
    kept.append(wanted)
    return tuple(sorted(kept, key=lambda count: -count.threshold))


def roc_items(curves: Curves) -> list[dict[str, Any]]:
    """生成 ROC 曲线点集。Args: curves。"""
    if curves.positives == 0 or curves.negatives == 0:
        return []
    made: list[dict[str, Any]] = [
        {
            "name": "全判负类",
            "threshold": None,
            "fpr": _ZERO,
            "tpr": _ZERO,
            "value": _ZERO,
        }
    ]
    for count in curves.grid:
        if count.is_all_negative:
            continue
        rate = count.true_positive / curves.positives
        made.append(
            {
                "name": threshold_text(count.threshold),
                "threshold": count.threshold,
                "fpr": count.false_positive / curves.negatives,
                "tpr": rate,
                "value": rate,
            }
        )
    return made


def pr_items(curves: Curves) -> list[dict[str, Any]]:
    """生成 PR 曲线点集。Args: curves。"""
    if curves.positives == 0 or curves.negatives == 0:
        return []
    made: list[dict[str, Any]] = []
    for count in curves.grid:
        if count.is_all_negative:
            continue
        guessed = count.true_positive + count.false_positive
        precision = None if guessed == 0 else count.true_positive / guessed
        made.append(
            {
                "name": threshold_text(count.threshold),
                "threshold": count.threshold,
                "recall": count.true_positive / curves.positives,
                "precision": precision,
                "value": precision,
            }
        )
    return made


def grid_items(curves: Curves) -> list[dict[str, Any]]:
    """生成阈值网格的四格计数与 F1 数据项。Args: curves。"""
    return [
        {
            "name": (
                "全判负类"
                if count.is_all_negative
                else threshold_text(count.threshold)
            ),
            "threshold": count.threshold,
            "tp": count.true_positive,
            "fp": count.false_positive,
            "tn": count.true_negative,
            "fn": count.false_negative,
            "value": _f1_of(count),
        }
        for count in curves.grid
    ]


def calibration_items(
    probabilities: Sequence[float],
    actual_positive: Sequence[bool],
    bins: int = CALIBRATION_BINS,
) -> list[dict[str, Any]]:
    """生成等宽分箱校准曲线数据项。

    Args: probabilities, actual_positive, bins。
    """
    seats = max(1, min(bins, MAX_ITEMS))
    sums = [_ZERO] * seats
    hits = [0] * seats
    counts = [0] * seats
    for value, flag in zip(probabilities, actual_positive, strict=True):
        seat = min(seats - 1, max(0, int(value * seats)))
        sums[seat] += value
        hits[seat] += 1 if flag else 0
        counts[seat] += 1
    return _calibration_rows(seats, sums, hits, counts)


def threshold_text(value: float) -> str:
    """阈值在界面上的写法：三位小数。

    Args: value。
    """
    return f"{value:.3f}"


def _auc_of(
    grid: Sequence[ThresholdCount], positives: int, negatives: int
) -> float:
    """ROC 曲线下面积，梯形法，从 (0,0) 起算。

    Args: grid, positives, negatives。
    """
    area = _ZERO
    last_fpr = _ZERO
    last_tpr = _ZERO
    for count in grid:
        fpr = count.false_positive / negatives
        tpr = count.true_positive / positives
        area += (fpr - last_fpr) * (tpr + last_tpr) / 2
        last_fpr, last_tpr = fpr, tpr
    return area


def _average_precision(grid: Sequence[ThresholdCount], positives: int) -> float:
    """按召回增量加权精确率计算 AP。Args: grid, positives。"""
    area = _ZERO
    last_recall = _ZERO
    for count in grid:
        recall = count.true_positive / positives
        guessed = count.true_positive + count.false_positive
        if guessed > 0:
            area += (recall - last_recall) * (count.true_positive / guessed)
        last_recall = recall
    return area


def _f1_of(count: ThresholdCount) -> float | None:
    """计算单个阈值处的 F1 分值，无定义时返回空。Args: count。"""
    predicted = count.true_positive + count.false_positive
    actual = count.true_positive + count.false_negative
    if predicted == 0 or actual == 0:
        return None
    precision = count.true_positive / predicted
    recall = count.true_positive / actual
    total = precision + recall
    return None if total == _ZERO else 2 * precision * recall / total


def _calibration_rows(
    seats: int,
    sums: Sequence[float],
    hits: Sequence[int],
    counts: Sequence[int],
) -> list[dict[str, Any]]:
    """每个非空箱的一行：预测均值、实际正类率、行数与够不够厚。

    Args: seats, sums, hits, counts。
    """
    return [
        {
            "name": f"{seat / seats:.1f}–{(seat + 1) / seats:.1f}",
            "value": hits[seat] / counts[seat],
            "predicted": sums[seat] / counts[seat],
            "actual": hits[seat] / counts[seat],
            "count": counts[seat],
            "is_sparse": counts[seat] < SPARSE_BIN_ROWS,
            "low": seat / seats,
            "high": (seat + 1) / seats,
        }
        for seat in range(seats)
        if counts[seat] > 0
    ]

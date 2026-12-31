"""通用监督模型的训练口径、双侧表现与结构解释。"""

import math
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import cast

import numpy as np

from platform_server.apps.modeling.operators.evalstats import even_sample
from platform_server.apps.modeling.operators.reporting import (
    MAX_CLOUD_POINTS,
    NOTE_ALERT,
    NOTE_HINT,
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
    Cloud,
    Item,
    ModelStructure,
    ReportBlock,
    Scale,
    annotated,
    breakdown_block,
    structure_block,
)

# 拟合概况口径说明
FROZEN_HINT = "模型冻结后可发布；测试数据不参与训练或标准化拟合"
SCALED_HINT = "特征已在训练集内标准化"  # 已标准化提示文案
UNSCALED_HINT = "特征未做标准化"  # 未标准化提示文案
OVERFIT_GAP = 0.2  # 过拟合风险提示阈值
MAX_SHOWN_IMPORTANCES = 20  # 特征重要度最大展示数量
CLOUD_DIGITS = 4  # 散点图坐标保留小数位
MATRIX_NDIM = 2  # 二维系数矩阵维度数


@dataclass(frozen=True)
class SupervisedRun:
    """监督拟合实际使用的样本、算法和告警。"""

    algorithm_name: str
    training_rows: int
    feature_count: int
    truth: tuple[float, ...]
    predicted: tuple[float, ...]
    is_classification: bool
    should_standardize: bool
    notices: tuple[str, ...]
    class_count: int = 0
    train_truth: tuple[float, ...] = ()
    train_predicted: tuple[float, ...] = ()
    importances: tuple[tuple[str, float], ...] = ()
    importance_label: str = ""
    class_counts: tuple[tuple[str, int], ...] = ()


def supervised_blocks(seen: SupervisedRun) -> tuple[ReportBlock, ...]:
    """展示拟合规模、双侧评分、过拟合提示与结构解释。Args: seen。"""
    blocks: list[ReportBlock] = [_gist_block(seen), _evaluation_block(seen)]
    if seen.is_classification:
        blocks.extend(_classification_charts(seen))
    else:
        blocks.extend(_regression_charts(seen))
    return tuple(blocks)


def extract_importances(
    estimator: object, keys: Sequence[str]
) -> tuple[tuple[tuple[str, float], ...], str]:
    """从原生估计器提取特征重要性或系数绝对值排行；Args: estimator, keys。"""
    native = _unwrap_native(estimator)
    raw = getattr(native, "feature_importances_", None)
    label = "特征重要度"
    if raw is None:
        raw = getattr(native, "coef_", None)
        label = "标准化系数绝对值"
    if raw is None or not keys:
        return (), ""
    scores = _flatten_scores(raw, len(keys))
    if scores is None:
        return (), ""
    total = math.fsum(scores)
    normalized = [value / total for value in scores] if total > 0 else scores
    ranked = sorted(
        zip(keys, normalized, strict=True),
        key=lambda item: item[1],
        reverse=True,
    )
    return (
        tuple(
            (key, round(value, 6))
            for key, value in ranked[:MAX_SHOWN_IMPORTANCES]
        ),
        label,
    )


def train_class_counts(truth: Sequence[float]) -> tuple[tuple[str, int], ...]:
    """统计训练集各类样本数；Args: truth。"""
    counts = Counter(truth)
    return tuple(
        (_class_label(value), counts[value]) for value in sorted(counts)
    )


def _gist_block(seen: SupervisedRun) -> ReportBlock:
    """构造监督模型拟合概况报告块。Args: seen。"""
    items: list[Item] = [
        {
            "key": "training_rows",
            "name": "训练行数",
            "value": seen.training_rows,
        },
        {"key": "test_rows", "name": "测试行数", "value": len(seen.truth)},
        {"key": "features", "name": "特征数", "value": seen.feature_count},
    ]
    if seen.is_classification:
        items.append(
            {"key": "classes", "name": "类别数", "value": seen.class_count}
        )
    gist = breakdown_block(
        BlockAt(zone="step", title="监督模型拟合概况"),
        Scale(label=seen.algorithm_name),
        items,
    )
    scaling = SCALED_HINT if seen.should_standardize else UNSCALED_HINT
    return annotated(
        annotated(gist, NOTE_HINT, (scaling, FROZEN_HINT)),
        NOTE_ALERT,
        seen.notices,
    )


def _evaluation_block(seen: SupervisedRun) -> ReportBlock:
    """构造监督模型评估指标报告块。Args: seen。"""
    if not seen.train_truth:
        score = _test_score(seen)
        metric = "测试准确率" if seen.is_classification else "测试均方根误差"
        return breakdown_block(
            BlockAt(zone="stats", title="留出测试集表现"),
            Scale(label=metric),
            [{"key": "score", "name": metric, "value": score}],
        )
    if seen.is_classification:
        return _classification_scores(seen)
    return _regression_scores(seen)


def _classification_scores(seen: SupervisedRun) -> ReportBlock:
    """构造分类模型训练与测试准确率对比块。Args: seen。"""
    train_acc = _accuracy(seen.train_truth, seen.train_predicted)
    test_acc = _accuracy(seen.truth, seen.predicted)
    block = breakdown_block(
        BlockAt(zone="stats", title="训练集与测试集表现对比", tier=TIER_SCALAR),
        Scale(label="两侧准确率对比：差距过大提示过拟合"),
        [
            {"key": "test_accuracy", "name": "测试准确率", "value": test_acc},
            {"key": "train_accuracy", "name": "训练准确率", "value": train_acc},
        ],
    )
    if (
        train_acc is not None
        and test_acc is not None
        and train_acc - test_acc > OVERFIT_GAP
    ):
        gap = train_acc - test_acc
        block = annotated(
            block,
            NOTE_ALERT,
            [
                f"训练准确率 {train_acc:.3f} 高于测试准确率 {test_acc:.3f}"
                f"（差距 {gap:.3f}），存在过拟合风险"
            ],
        )
    return block


def _regression_scores(seen: SupervisedRun) -> ReportBlock:
    """构造回归模型训练与测试误差对比块。Args: seen。"""
    train_rmse = _rmse(seen.train_truth, seen.train_predicted)
    test_rmse = _rmse(seen.truth, seen.predicted)
    train_r2 = _r2(seen.train_truth, seen.train_predicted)
    test_r2 = _r2(seen.truth, seen.predicted)
    block = breakdown_block(
        BlockAt(zone="stats", title="训练集与测试集表现对比", tier=TIER_SCALAR),
        Scale(label="两侧误差与决定系数对比：差距过大提示过拟合"),
        [
            {"key": "test_rmse", "name": "测试 RMSE", "value": test_rmse},
            {"key": "train_rmse", "name": "训练 RMSE", "value": train_rmse},
            {"key": "test_r2", "name": "测试 R²", "value": test_r2},
            {"key": "train_r2", "name": "训练 R²", "value": train_r2},
        ],
    )
    if (
        train_r2 is not None
        and test_r2 is not None
        and train_r2 - test_r2 > OVERFIT_GAP
    ):
        gap = train_r2 - test_r2
        block = annotated(
            block,
            NOTE_ALERT,
            [
                f"训练集 R² {train_r2:.3f}、测试集 R² {test_r2:.3f}"
                f"（差 {gap:.3f}），模型可能存在过拟合"
            ],
        )
    return block


def _regression_charts(seen: SupervisedRun) -> list[ReportBlock]:
    """构造回归模型散点图与特征贡献报告块。Args: seen。"""
    if not seen.train_truth and not seen.importances:
        return []
    clouds = _regression_clouds(seen.truth, seen.predicted)
    importances = [
        {"key": key, "value": value} for key, value in seen.importances
    ]
    if not clouds and not importances:
        return []
    return [
        structure_block(
            BlockAt(
                zone="charts",
                title="预测散点与特征贡献",
                tier=TIER_LARGE,
                is_primary=True,
            ),
            ModelStructure(importances=importances, clouds=clouds),
        )
    ]


def _classification_charts(seen: SupervisedRun) -> list[ReportBlock]:
    """构造分类模型类别分布与特征重要度报告块。Args: seen。"""
    blocks: list[ReportBlock] = []
    if seen.class_counts:
        blocks.append(
            breakdown_block(
                BlockAt(
                    zone="charts",
                    title="训练集类别分布",
                    tier=TIER_SMALL,
                    is_primary=True,
                ),
                Scale(label="训练集中各类别的样本计数", unit="行"),
                [
                    {"name": label, "value": count}
                    for label, count in seen.class_counts[:20]
                ],
            )
        )
    if seen.importances:
        blocks.append(
            structure_block(
                BlockAt(
                    zone="charts",
                    title=seen.importance_label or "特征重要度",
                    tier=TIER_SMALL,
                    is_primary=not blocks,
                ),
                ModelStructure(
                    importances=[
                        {"key": key, "value": value}
                        for key, value in seen.importances
                    ]
                ),
            )
        )
    return blocks


def _regression_clouds(
    truth: Sequence[float], predicted: Sequence[float]
) -> tuple[Cloud, ...]:
    """构造预测对比与残差分布散点数据。Args: truth, predicted。"""
    pairs = even_sample(
        tuple(zip(truth, predicted, strict=True)), MAX_CLOUD_POINTS
    )
    if not pairs:
        return ()
    truth_points = [
        [round(guess, CLOUD_DIGITS), round(actual, CLOUD_DIGITS)]
        for actual, guess in pairs
    ]
    residual_points = [
        [round(guess, CLOUD_DIGITS), round(actual - guess, CLOUD_DIGITS)]
        for actual, guess in pairs
    ]
    return (
        Cloud(
            key="truth",
            name="预测值对真实值",
            mode="pairs",
            x_label="预测值",
            y_label="真实值",
            points=truth_points,
        ),
        Cloud(
            key="residual",
            name="残差对预测值",
            mode="residual",
            x_label="预测值",
            y_label="残差",
            points=residual_points,
        ),
    )


def _unwrap_native(estimator: object) -> object:
    """提取包装估计器中的核心模型对象。Args: estimator。"""
    steps: object = getattr(estimator, "named_steps", None)
    if isinstance(steps, Mapping):
        return cast(Mapping[str, object], steps).get("model", estimator)
    return estimator


def _flatten_scores(raw: object, expected: int) -> list[float] | None:
    """将特征权重或重要度归一化为等长一维得分列表。Args: raw, expected。"""
    try:
        array = np.asarray(raw, dtype=float)
    except (TypeError, ValueError):
        return None
    if array.ndim == MATRIX_NDIM:
        array = np.mean(np.abs(array), axis=0)
    elif array.ndim == 1:
        array = np.abs(array)
    else:
        return None
    if array.size != expected:
        return None
    values = [float(item) for item in array.tolist()]
    return values if all(math.isfinite(item) for item in values) else None


def _class_label(value: float) -> str:
    """将数值类别格式化为展示标签。Args: value。"""
    return str(int(value)) if value.is_integer() else str(value)


def _test_score(seen: SupervisedRun) -> float | None:
    """计算留出测试集的核心评估指标。Args: seen。"""
    if seen.is_classification:
        return _accuracy(seen.truth, seen.predicted)
    return _rmse(seen.truth, seen.predicted)


def _accuracy(
    truth: Sequence[float], predicted: Sequence[float]
) -> float | None:
    """计算分类准确率。Args: truth, predicted。"""
    if not truth:
        return None
    return sum(
        actual == guess for actual, guess in zip(truth, predicted, strict=True)
    ) / len(truth)


def _rmse(truth: Sequence[float], predicted: Sequence[float]) -> float | None:
    """计算回归均方根误差。Args: truth, predicted。"""
    if not truth:
        return None
    differences = [
        actual - guess for actual, guess in zip(truth, predicted, strict=True)
    ]
    if not all(math.isfinite(value) for value in differences):
        return None
    scale = max(abs(value) for value in differences)
    if scale == 0:
        return 0.0
    value = (
        math.sqrt(
            math.fsum(
                (item / scale) ** 2 / len(differences) for item in differences
            )
        )
        * scale
    )
    return value if math.isfinite(value) else None


def _r2(truth: Sequence[float], predicted: Sequence[float]) -> float | None:
    """计算回归决定系数。Args: truth, predicted。"""
    if not truth:
        return None
    mean_truth = math.fsum(truth) / len(truth)
    total = math.fsum((value - mean_truth) ** 2 for value in truth)
    if total == 0:
        return None
    residual = math.fsum(
        (actual - guess) ** 2
        for actual, guess in zip(truth, predicted, strict=True)
    )
    score = 1.0 - residual / total
    return score if math.isfinite(score) else None

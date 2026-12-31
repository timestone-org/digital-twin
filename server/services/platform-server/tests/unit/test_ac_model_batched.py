"""成批预测与逐行预测结果严格一致的契约测试。"""

import numpy as np
from integration.legacy_hvac.artifact import (
    StagePair,
    predict_mixture,
    predict_mixture_many,
)
from integration.legacy_hvac.estimators import (
    DurationForest,
    ZeroClassifier,
)

ROWS = [  # 拟合测试模型用的合成特征行
    [float(index % 7), float(index % 3), float("nan") if index % 5 else 1.0]
    for index in range(40)
]
# 对比批量与逐行推理的探针特征行
PROBES = [[0.0, 1.0, 1.0], [3.0, 2.0, float("nan")], [6.0, 0.0, 1.0]]


def _pair() -> StagePair:
    """构造在合成数据上拟合完成的两阶段测试模型对。"""
    classifier = ZeroClassifier()
    classifier.fit(
        ROWS,
        [index % 4 == 0 for index in range(len(ROWS))],
        sample_weight=[1.0] * len(ROWS),
    )
    forest = DurationForest()
    forest.fit(
        ROWS,
        [5.0 + 3.0 * (index % 7) for index in range(len(ROWS))],
        sample_weight=[1.0] * len(ROWS),
    )
    return StagePair(zero_classifier=classifier, duration_forest=forest)


def test_batched_quantiles_equal_row_by_row() -> None:
    """验证批量分位数预测与逐行预测结果完全一致。"""
    forest = _pair().duration_forest
    assert forest is not None
    levels = [[0.1, 0.5, 0.9], [0.5], [0.2, 0.8]]
    batched = forest.quantiles_many(PROBES, levels)
    single = [
        forest.quantiles_at(row, level)
        for row, level in zip(PROBES, levels, strict=True)
    ]
    np.testing.assert_array_equal(
        np.concatenate(batched), np.concatenate(single)
    )


def test_batched_zero_probability_equals_row_by_row() -> None:
    """验证批量零概率预测与逐行预测结果完全一致。"""
    classifier = _pair().zero_classifier
    batched = classifier.proba_zero_many(PROBES)
    single = [classifier.proba_zero(row) for row in PROBES]
    np.testing.assert_array_equal(batched, single)


def test_batched_mixture_equals_row_by_row() -> None:
    """验证混合达标状态下的批量预测与逐行预测结果完全一致。"""
    pair = _pair()
    known: list[float | None] = [None, 1.0, 0.0]
    batched = predict_mixture_many(pair, PROBES, known_compliance=known)
    single = [
        predict_mixture(pair, row, known_compliance=fact)
        for row, fact in zip(PROBES, known, strict=True)
    ]
    assert batched == single

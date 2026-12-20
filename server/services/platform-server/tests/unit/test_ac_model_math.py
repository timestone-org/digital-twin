"""时间切折、样本权重、预测评估与可靠性门控的单元测试。"""

import math
from datetime import UTC, datetime, timedelta

import pytest

from platform_server.apps.hvac.modeling.evaluation import (
    OofPrediction,
    set_key,
    summarize,
)
from platform_server.apps.hvac.modeling.folds import time_fold_ids
from platform_server.apps.hvac.modeling.gating import (
    RELIABILITY_INDICATIVE,
    RELIABILITY_RELIABLE,
    RELIABILITY_WEAK,
    reliability,
)
from platform_server.apps.hvac.modeling.weights import decay_weights

BASE = datetime(2026, 6, 1, tzinfo=UTC)  # 测试评估与权重基准时刻


def test_folds_are_contiguous_time_blocks() -> None:
    """验证时间切折生成顺序连续的块索引。"""
    ids = time_fold_ids(11, 5)
    assert len(ids) == 11
    assert ids == sorted(ids)
    assert set(ids) == {0, 1, 2, 3, 4}


def test_fold_sizes_differ_by_at_most_one() -> None:
    """验证各时间折样本量均衡且差值不超过一。"""
    ids = time_fold_ids(13, 5)
    sizes = [ids.count(fold) for fold in range(5)]
    assert sizes == [3, 3, 3, 2, 2]


def test_folds_shrink_when_samples_are_few() -> None:
    """验证样本少于请求折数时自动收缩以避免空折。"""
    assert time_fold_ids(3, 5) == [0, 1, 2]


def test_folds_reject_degenerate_inputs() -> None:
    """验证样本数或折数过小时拒绝切折。"""
    with pytest.raises(ValueError, match="至少"):
        time_fold_ids(1, 5)
    with pytest.raises(ValueError, match="至少"):
        time_fold_ids(10, 1)


def test_weights_halve_every_half_life() -> None:
    """验证样本时间衰减权重遵循半衰期定义。"""
    moments = [BASE - timedelta(days=180), BASE - timedelta(days=90), BASE]
    found = decay_weights(moments, half_life_days=180.0)
    assert found[2] == 1.0
    assert found[0] == pytest.approx(0.5)
    assert found[1] == pytest.approx(math.sqrt(0.5))


def test_weights_depend_on_data_not_on_when_training_runs() -> None:
    """验证权重计算仅取决于样本自身时刻而与运行时间无关。"""
    moments = [BASE - timedelta(days=30), BASE]
    assert decay_weights(moments, half_life_days=30.0) == [0.5, 1.0]


def oof(
    *,
    minute: int,
    actual: int,
    p50: float,
    running: tuple[str, ...] = ("K11",),
) -> OofPrediction:
    """构造固定区间宽度的测试折外预测记录。

    Args: minute, actual, p50, running。
    """
    return OofPrediction(
        started_at=BASE + timedelta(minutes=minute),
        running_set=running,
        actual_minutes=actual,
        p10=p50 - 10,
        p50=p50,
        p90=p50 + 10,
        fold=0,
    )


def test_summary_reports_error_and_interval_quality() -> None:
    """验证总体评估汇总误差指标及区间覆盖质量。"""
    rows = [
        oof(minute=0, actual=30, p50=33.0),
        oof(minute=1, actual=40, p50=39.0),
        oof(minute=2, actual=50, p50=30.0),
    ]
    metrics = summarize(rows, serving_sets=[["K11"]])
    assert metrics.overall.count == 3
    assert metrics.overall.mae == pytest.approx((3 + 1 + 20) / 3)
    assert metrics.overall.medae == 3.0
    assert metrics.overall.coverage == pytest.approx(2 / 3)
    assert metrics.overall.mean_width == pytest.approx(20.0)


def test_by_set_groups_only_the_serving_sets() -> None:
    """验证分组汇总仅包含指定的服务组合。"""
    rows = [
        oof(minute=0, actual=30, p50=30.0),
        oof(minute=1, actual=40, p50=44.0, running=("K11", "K12")),
    ]
    metrics = summarize(rows, serving_sets=[["K12", "K11"]])
    assert metrics.overall.count == 2
    block = metrics.by_set["K11+K12"]
    assert block is not None
    assert block.count == 1
    assert block.mae == 4.0


def test_a_serving_set_with_no_samples_is_none_not_zero() -> None:
    """验证无样本的服务组合评估结果为空而非零。"""
    metrics = summarize(
        [oof(minute=0, actual=30, p50=30.0)], serving_sets=[["K16"]]
    )
    assert metrics.by_set["K16"] is None


def test_set_key_is_order_insensitive() -> None:
    """验证组合规范键对机组输入顺序不敏感。"""
    assert set_key(["K12", "K11"]) == set_key(("K11", "K12")) == "K11+K12"


def test_hot_rows_get_their_own_stats() -> None:
    """验证非零等待样本拥有独立的误差与命中率统计。"""
    rows = [
        oof(minute=0, actual=0, p50=0.0),
        oof(minute=1, actual=0, p50=0.0),
        oof(minute=2, actual=30, p50=40.0),
        oof(minute=3, actual=60, p50=0.0),
    ]
    metrics = summarize(rows, serving_sets=[["K11"]])
    overall = metrics.overall
    assert overall.hot is not None
    assert overall.hot.count == 2
    assert overall.hot.mae == pytest.approx((10 + 60) / 2)
    assert overall.zero_count == 2
    assert overall.zero_hit_rate == pytest.approx(1.0)
    assert overall.hot_hit_rate == pytest.approx(0.5)


def test_all_zero_rows_leave_hot_stats_as_none() -> None:
    """验证全为零样本时非零统计与命中率为空。"""
    rows = [oof(minute=0, actual=0, p50=0.0)]
    metrics = summarize(rows, serving_sets=[["K11"]])
    assert metrics.overall.hot is None
    assert metrics.overall.hot_hit_rate is None
    assert metrics.overall.zero_hit_rate == pytest.approx(1.0)


def test_all_hot_rows_leave_zero_rate_as_none() -> None:
    """验证全为非零样本时判零率为空。"""
    rows = [oof(minute=0, actual=30, p50=25.0)]
    metrics = summarize(rows, serving_sets=[["K11"]])
    assert metrics.overall.zero_count == 0
    assert metrics.overall.zero_hit_rate is None
    assert metrics.overall.hot_hit_rate == pytest.approx(1.0)


def test_r_squared_reports_how_much_variance_the_model_explains() -> None:
    """验证决定系数计算结果与理论定义一致。"""
    rows = [
        oof(minute=0, actual=10, p50=12.0),
        oof(minute=1, actual=20, p50=19.0),
        oof(minute=2, actual=30, p50=32.0),
    ]
    metrics = summarize(rows, serving_sets=[["K11"]])
    assert metrics.overall.r2 == pytest.approx(1 - 9 / 200)


def test_r_squared_is_one_when_every_prediction_is_exact() -> None:
    """验证完全准确预测时决定系数为一。"""
    rows = [
        oof(minute=0, actual=10, p50=10.0),
        oof(minute=1, actual=30, p50=30.0),
    ]
    metrics = summarize(rows, serving_sets=[["K11"]])
    assert metrics.overall.r2 == pytest.approx(1.0)


def test_r_squared_can_go_negative_when_the_model_beats_nothing() -> None:
    """验证预测差于均值基线时决定系数允许为负。"""
    rows = [
        oof(minute=0, actual=10, p50=40.0),
        oof(minute=1, actual=30, p50=0.0),
    ]
    metrics = summarize(rows, serving_sets=[["K11"]])
    assert metrics.overall.r2 is not None
    assert metrics.overall.r2 < 0


def test_r_squared_is_none_when_the_actuals_have_no_spread() -> None:
    """验证实际值无波动时决定系数为空。"""
    rows = [
        oof(minute=0, actual=20, p50=20.0),
        oof(minute=1, actual=20, p50=25.0),
    ]
    metrics = summarize(rows, serving_sets=[["K11"]])
    assert metrics.overall.r2 is None


def test_r_squared_is_none_for_a_single_sample() -> None:
    """验证单条样本时决定系数为空。"""
    metrics = summarize(
        [oof(minute=0, actual=20, p50=25.0)], serving_sets=[["K11"]]
    )
    assert metrics.overall.r2 is None


def test_hot_rows_get_their_own_r_squared() -> None:
    """验证非零样本块拥有独立计算的决定系数。"""
    rows = [
        oof(minute=0, actual=0, p50=0.0),
        oof(minute=1, actual=0, p50=0.0),
        oof(minute=2, actual=30, p50=40.0),
        oof(minute=3, actual=60, p50=50.0),
    ]
    metrics = summarize(rows, serving_sets=[["K11"]])
    hot = metrics.overall.hot
    assert hot is not None
    assert metrics.overall.r2 == pytest.approx(1 - 200 / 2475)
    assert hot.r2 == pytest.approx(1 - 200 / 450)


@pytest.mark.parametrize(
    ("width", "expected"),
    [
        (30.0, RELIABILITY_RELIABLE),
        (30.1, RELIABILITY_INDICATIVE),
        (60.0, RELIABILITY_INDICATIVE),
        (60.1, RELIABILITY_WEAK),
    ],
)
def test_reliability_tiers_follow_the_interval_width(
    width: float, expected: str
) -> None:
    """验证可靠性分档仅依据预测区间宽度判定。

    Args: width, expected。
    """
    assert reliability(width) == expected

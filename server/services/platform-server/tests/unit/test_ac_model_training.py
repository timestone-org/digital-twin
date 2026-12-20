"""空调时长模型训练管线与工件加载护栏的单元测试。"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest
from integration.legacy_hvac.artifact import (
    FORMAT_VERSION,
    ArtifactRejected,
    load,
    predict_mixture,
    predict_quantiles,
)
from integration.legacy_hvac.estimators import DurationForest
from integration.legacy_hvac.training import (
    MIN_SAMPLES,
    InsufficientSamples,
    TrainedModel,
    train,
)

from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    StartConditions,
    build_row,
)
from unit.test_ac_model_features import TZ, UNITS

BASE = datetime(2026, 1, 5, 0, 0, tzinfo=UTC)  # 合成训练样本起始时刻
SHORTEST_HOT_MINUTES = 8.0  # 合成样本中最短非零等待时长


def sample(index: int) -> EpisodeSample:
    """构造指定序号的合成开机事件样本。

    Args: index。
    """
    is_instant = index % 5 < 2
    over = 0.0 if is_instant else 1.0 + (index % 6)
    running = ("K11",) if index % 3 else ("K11", "K12")
    duration = 0 if is_instant else int(8 * over)
    return EpisodeSample(
        conditions=StartConditions(
            started_at=BASE + timedelta(days=index, minutes=index),
            running_set=running,
            idle_minutes=390,
            readings={
                "K11": {
                    "workshop_temp_avg": (24.0 if is_instant else 26.0) + over
                },
                "K12": {"workshop_temp_avg": 25.0},
            },
        ),
        duration_minutes=duration,
    )


@pytest.fixture(scope="module")
def trained() -> TrainedModel:
    """提供模块级复用的合成数据训练结果。"""
    return train(
        [sample(index) for index in range(80)],
        units=UNITS,
        timezone=TZ,
        half_life_days=180.0,
        serving_sets=[["K11"], ["K11", "K12"]],
    )


def test_only_samples_after_the_initial_training_window_get_predictions(
    trained: TrainedModel,
) -> None:
    """验证仅初始训练窗之后的样本生成唯一前向验证预测。

    Args: trained。
    """
    assert trained.sample_count == 80
    assert trained.contradictory_count == 0
    assert len(trained.oof) == 66
    assert len({row.started_at for row in trained.oof}) == 66
    assert (
        min(row.started_at for row in trained.oof)
        == sample(14).conditions.started_at
    )


def test_the_model_learns_the_synthetic_physics(
    trained: TrainedModel,
) -> None:
    """验证训练模型的前向预测误差显著优于均值基线。

    Args: trained。
    """
    actuals = [row.actual_minutes for row in trained.oof]
    mean = sum(actuals) / len(actuals)
    baseline = sum(abs(value - mean) for value in actuals) / len(actuals)
    mae = sum(abs(row.p50 - row.actual_minutes) for row in trained.oof) / len(
        trained.oof
    )
    assert mae < baseline * 0.6


def test_instant_and_delayed_starts_are_told_apart(
    trained: TrainedModel,
) -> None:
    """验证模型能区分瞬时达标开机与延迟达标开机。

    Args: trained。
    """
    instants = [row for row in trained.oof if row.actual_minutes == 0]
    delayed = [row for row in trained.oof if row.actual_minutes >= 16]
    zero_hit = sum(1 for row in instants if row.p50 < 1.0) / len(instants)
    delayed_hit = sum(1 for row in delayed if row.p50 >= 5.0) / len(delayed)
    assert zero_hit > 0.8
    assert delayed_hit > 0.8


def test_positive_duration_distribution_cannot_include_zero_anchors(
    trained: TrainedModel,
) -> None:
    """验证正时长条件分布不包含零时长锚点。

    Args: trained。
    """
    bundle = load(
        trained.artifact.payload,
        digest=trained.artifact.digest,
        format_version=trained.artifact.format_version,
        trained_sklearn_version=trained.artifact.sklearn_version,
    )
    pair, _ = bundle.pair_for("K11")
    assert pair.duration_forest is not None
    instant = build_row(sample(0).conditions, units=UNITS, timezone=TZ)
    (median,) = pair.duration_forest.quantiles_at(instant, [0.5])
    assert median >= SHORTEST_HOT_MINUTES - 1e-9


def test_positive_durations_are_not_swamped_by_zero_samples(
    trained: TrainedModel,
) -> None:
    """验证延迟达标样本的预测不会被零样本淹没。

    Args: trained。
    """
    delayed = [row for row in trained.oof if row.actual_minutes >= 16]
    assert sum(1 for row in delayed if row.p50 >= 5.0) / len(delayed) > 0.8


def test_quantiles_are_ordered_and_non_negative(
    trained: TrainedModel,
) -> None:
    """验证预测分位数保持非负且单调有序。

    Args: trained。
    """
    for row in trained.oof:
        assert 0 <= row.p10 <= row.p50 <= row.p90


def test_a_room_that_always_complies_instantly_has_no_stage_b() -> None:
    """验证仅含零时长样本的房间不产出正时长阶段模型。"""
    rows = [
        EpisodeSample(conditions=sample(index).conditions, duration_minutes=0)
        for index in range(MIN_SAMPLES)
    ]
    trained = train(rows, units=UNITS, timezone=TZ, half_life_days=180.0)
    bundle = load(
        trained.artifact.payload,
        digest=trained.artifact.digest,
        format_version=trained.artifact.format_version,
        trained_sklearn_version=trained.artifact.sklearn_version,
    )
    assert bundle.pooled.duration_forest is None


def test_history_only_readings_do_not_change_forward_predictions() -> None:
    """验证仅历史可得的读数字段不影响前向预测结果。"""
    episodes = [sample(index) for index in range(40)]
    enriched = [
        replace(
            episode,
            conditions=replace(
                episode.conditions,
                readings={
                    **episode.conditions.readings,
                    "K11": {
                        **episode.conditions.readings["K11"],
                        "supply_air_temp": 18.0 + episode.duration_minutes / 4,
                    },
                },
            ),
        )
        for episode in episodes
    ]

    def fit(rows: list[EpisodeSample]) -> TrainedModel:
        """基于给定样本运行训练并返回结果。Args: rows。"""
        return train(rows, units=UNITS, timezone=TZ, half_life_days=180.0)

    assert fit(enriched).oof == fit(episodes).oof


def test_training_is_deterministic() -> None:
    """验证相同样本重复训练产出一致的模型摘要。"""
    samples = [sample(index) for index in range(40)]
    first = train(samples, units=UNITS, timezone=TZ, half_life_days=180.0)
    second = train(samples, units=UNITS, timezone=TZ, half_life_days=180.0)
    assert first.artifact.digest == second.artifact.digest


def test_too_few_samples_refuse_to_train() -> None:
    """验证样本数不足时训练被拒绝并提示最小门槛。"""
    with pytest.raises(InsufficientSamples, match=str(MIN_SAMPLES)):
        train(
            [sample(index) for index in range(MIN_SAMPLES - 1)],
            units=UNITS,
            timezone=TZ,
            half_life_days=180.0,
        )


def test_each_serving_set_gets_its_own_submodel_when_it_can(
    trained: TrainedModel,
) -> None:
    """验证样本充足的服务组合使用专属子模型而不足者回退共用模型。

    Args: trained。
    """
    bundle = load(
        trained.artifact.payload,
        digest=trained.artifact.digest,
        format_version=trained.artifact.format_version,
        trained_sklearn_version=trained.artifact.sklearn_version,
    )
    _, solo_dedicated = bundle.pair_for("K11")
    _, pair_dedicated = bundle.pair_for("K11+K12")
    assert solo_dedicated is True
    assert pair_dedicated is False


def test_the_artifact_round_trips_and_predicts(
    trained: TrainedModel,
) -> None:
    """验证模型工件加载后可产出有序非负的分位预测。

    Args: trained。
    """
    bundle = load(
        trained.artifact.payload,
        digest=trained.artifact.digest,
        format_version=trained.artifact.format_version,
        trained_sklearn_version=trained.artifact.sklearn_version,
    )
    row = build_row(sample(0).conditions, units=UNITS, timezone=TZ)
    pair, is_dedicated = bundle.pair_for("K11")
    p10, p50, p90 = predict_quantiles(pair, row)
    assert is_dedicated is True
    assert 0 <= p10 <= p50 <= p90


def test_mixture_reports_the_instant_probability(
    trained: TrainedModel,
) -> None:
    """验证混合预测输出合法的瞬时达标概率且区分带内外状态。

    Args: trained。
    """
    bundle = load(
        trained.artifact.payload,
        digest=trained.artifact.digest,
        format_version=trained.artifact.format_version,
        trained_sklearn_version=trained.artifact.sklearn_version,
    )
    pair, _ = bundle.pair_for("K11")
    instant = build_row(sample(0).conditions, units=UNITS, timezone=TZ)
    delayed = build_row(sample(14).conditions, units=UNITS, timezone=TZ)
    hot_p0 = predict_mixture(pair, delayed).instant_probability
    cold_p0 = predict_mixture(pair, instant).instant_probability
    assert 0.0 <= hot_p0 <= 1.0
    assert 0.0 <= cold_p0 <= 1.0
    assert cold_p0 > hot_p0


def test_duration_forest_speaks_minutes_despite_log_scale() -> None:
    """验证时长预测模型对外输出原始分钟刻度。"""
    forest = DurationForest()
    rows = [[float(index % 7), 1.0] for index in range(60)]
    forest.fit(rows, [30.0] * 60, sample_weight=[1.0] * 60)
    found = forest.quantiles_at([3.0, 1.0], [0.1, 0.5, 0.9])
    assert found == pytest.approx([30.0, 30.0, 30.0], rel=1e-6)


def test_a_tampered_payload_is_rejected_with_a_reason(
    trained: TrainedModel,
) -> None:
    """验证摘要不符的篡改工件会被拒绝加载。

    Args: trained。
    """
    with pytest.raises(ArtifactRejected, match="摘要不符"):
        load(
            trained.artifact.payload + b"x",
            digest=trained.artifact.digest,
            format_version=FORMAT_VERSION,
            trained_sklearn_version=trained.artifact.sklearn_version,
        )


def test_an_unknown_format_version_is_rejected(
    trained: TrainedModel,
) -> None:
    """验证未知格式版本的工件会被拒绝加载。

    Args: trained。
    """
    with pytest.raises(ArtifactRejected, match="工件格式"):
        load(
            trained.artifact.payload,
            digest=trained.artifact.digest,
            format_version=FORMAT_VERSION + 1,
            trained_sklearn_version=trained.artifact.sklearn_version,
        )


def test_a_cross_version_artifact_is_rejected(
    trained: TrainedModel,
) -> None:
    """验证不兼容版本训练的工件会被拒绝加载。

    Args: trained。
    """
    with pytest.raises(ArtifactRejected, match="sklearn"):
        load(
            trained.artifact.payload,
            digest=trained.artifact.digest,
            format_version=FORMAT_VERSION,
            trained_sklearn_version="0.24.9",
        )

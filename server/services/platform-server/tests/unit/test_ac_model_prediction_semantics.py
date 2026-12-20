"""已知达标状态、正时长支持集与前向评估的预测契约。"""

from dataclasses import replace
from datetime import timedelta

import pytest
from integration.legacy_ac_predictor import score_set
from integration.legacy_hvac.artifact import ModelBundle, load, seal
from integration.legacy_hvac.candidate import compare
from integration.legacy_hvac.estimators import ZeroClassifier
from integration.legacy_hvac.training import train

from platform_server.apps.hvac.errors import (
    ModelArtifactUnusable,
    ModelNotReady,
)
from platform_server.apps.hvac.modeling.features import EpisodeSample
from platform_server.apps.hvac.schemas import PredictIn
from unit.test_ac_model_features import TZ, UNITS
from unit.test_ac_model_training import BASE, sample


@pytest.fixture(scope="module")
def bundle() -> ModelBundle:
    """提供模块级复用的合成数据训练模型包。"""
    samples: list[EpisodeSample] = []
    for index in range(80):
        source = sample(index)
        readings = {
            serial: {**values, "workshop_humidity_avg": 55.0}
            for serial, values in source.conditions.readings.items()
        }
        samples.append(
            replace(
                source, conditions=replace(source.conditions, readings=readings)
            )
        )
    trained = train(samples, units=UNITS, timezone=TZ, half_life_days=180.0)
    return load(
        trained.artifact.payload,
        digest=trained.artifact.digest,
        format_version=trained.artifact.format_version,
        trained_sklearn_version=trained.artifact.sklearn_version,
    )


def request(temperature: float) -> PredictIn:
    """构造指定车间温度读数的预测请求。

    Args: temperature。
    """
    return PredictIn.model_validate(
        {
            "running_set": ["K11"],
            "at": BASE,
            "idle_minutes": 390,
            "readings": {
                "K11": {
                    "workshop_temp_avg": temperature,
                    "workshop_humidity_avg": 55.0,
                },
                "K12": {
                    "workshop_temp_avg": 25.0,
                    "workshop_humidity_avg": 55.0,
                },
            },
        }
    )


def test_known_noncompliant_start_cannot_be_predicted_as_instant(
    bundle: ModelBundle,
) -> None:
    """验证已知未达标开机不会被预测为瞬时达标。

    Args: bundle。
    """
    found = score_set(bundle, ["K11"], payload=request(26.01))
    assert found.instant_probability == 0.0
    assert found.p50 >= 8.0 - 1e-9


def test_known_compliant_start_is_zero_even_at_the_band_edge(
    bundle: ModelBundle,
) -> None:
    """验证压线达标开机预测结果为零分钟。

    Args: bundle。
    """
    found = score_set(bundle, ["K11"], payload=request(26.0))
    assert found.instant_probability == 1.0
    assert (found.p10, found.p50, found.p90) == (0.0, 0.0, 0.0)


def test_legacy_artifact_cannot_predict_without_compliance_limits(
    bundle: ModelBundle,
) -> None:
    """验证缺乏达标条件的旧模型包拒绝预测。

    Args: bundle。
    """
    unfitted = replace(
        bundle,
        units=tuple(
            replace(unit, bands={}, winter_bands={}) for unit in bundle.units
        ),
    )
    with pytest.raises(ModelNotReady, match="没有有效达标条件"):
        score_set(unfitted, ["K11"], payload=request(26.0))


def test_missing_positive_history_cannot_claim_zero_wait(
    bundle: ModelBundle,
) -> None:
    """验证缺少正时长历史支持时拒绝预测未达标开机为零等待。

    Args: bundle。
    """
    empty = replace(bundle, pooled=replace(bundle.pooled, duration_forest=None))
    with pytest.raises(ModelArtifactUnusable, match="非零时长"):
        score_set(empty, ["K11"], payload=request(26.01))


def test_zero_only_room_needs_observed_compliance_to_report_zero(
    bundle: ModelBundle,
) -> None:
    """验证仅含零时长历史的房间在缺少观测读数时拒绝报零。

    Args: bundle。
    """
    classifier = ZeroClassifier()
    classifier.fit([[0.0]], [True], [1.0])
    pair = replace(
        bundle.pooled, duration_forest=None, zero_classifier=classifier
    )
    unknown = PredictIn(running_set=["K11"], at=BASE)
    with pytest.raises(ModelArtifactUnusable, match="非零时长"):
        score_set(replace(bundle, pooled=pair), ["K11"], payload=unknown)


def test_zero_only_set_uses_room_duration_for_hot_starts(
    bundle: ModelBundle,
) -> None:
    """验证无正时长历史的组合在带外开机时回退使用房间级时长预测。

    Args: bundle。
    """
    specialized = replace(
        bundle, by_set={"K11": replace(bundle.pooled, duration_forest=None)}
    )
    hot = request(28.0)
    expected = score_set(bundle, ["K11"], payload=hot)
    assert score_set(specialized, ["K11"], payload=hot) == expected
    assert score_set(specialized, ["K11"], payload=request(24.0)).is_dedicated
    observed = sample(2)
    comparison = compare([observed], seal(specialized), seal(bundle))
    assert comparison.incumbent_mae == comparison.candidate_mae


def test_forward_evaluation_uses_room_duration_for_zero_only_set() -> None:
    """验证前向评估中仅零时长组合在正时长样本上给出正向预测。"""
    rows: list[EpisodeSample] = []
    for index in range(72):
        hot = index % 4 == 0 or index >= 60
        source = sample(2 if hot else 0)
        rows.append(
            replace(
                source,
                conditions=replace(
                    source.conditions,
                    running_set=("K12",) if index % 4 == 0 else ("K11",),
                    started_at=BASE + timedelta(days=index),
                ),
            )
        )
    trained = train(
        rows,
        units=UNITS,
        timezone=TZ,
        half_life_days=180.0,
        serving_sets=[["K11"]],
    )
    last_single = [
        row
        for row in trained.oof
        if row.running_set == ("K11",) and row.actual_minutes > 0
    ]
    assert last_single
    assert all(row.p50 > 0 for row in last_single)


def test_future_answers_cannot_change_earlier_validation_predictions() -> None:
    """验证修改未来样本标签不影响更早窗口的前向验证预测。"""
    samples = [sample(index) for index in range(40)]
    changed = [
        (
            replace(row, duration_minutes=55)
            if index >= 32 and row.duration_minutes > 0
            else row
        )
        for index, row in enumerate(samples)
    ]
    first = train(samples, units=UNITS, timezone=TZ, half_life_days=180.0)
    second = train(changed, units=UNITS, timezone=TZ, half_life_days=180.0)
    cutoff = BASE + timedelta(days=20)
    before = {
        row.started_at: row.p50 for row in first.oof if row.started_at < cutoff
    }
    after = {
        row.started_at: row.p50 for row in second.oof if row.started_at < cutoff
    }
    assert before
    assert before == after

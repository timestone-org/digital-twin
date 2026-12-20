"""验证空调模型自动换版对已封存模型的同标签对比契约。"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from integration.legacy_hvac.artifact import (
    ModelBundle,
    StagePair,
    seal,
)
from integration.legacy_hvac.candidate import (
    FitSettings,
    Incumbent,
    compare,
    fit_candidate,
)
from integration.legacy_hvac.estimators import (
    DurationForest,
    ZeroClassifier,
)

from platform_server.apps.hvac.modeling.features import (
    FEATURE_VERSION,
    EpisodeSample,
    StartConditions,
    build_row,
    feature_names,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)

BASE = datetime(2026, 4, 1, tzinfo=UTC)  # 测试样本基准时间
# 测试空调机组定义
UNIT = RoomUnit("K01", {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(25))})
SETTINGS = FitSettings([UNIT], "Asia/Shanghai", 7, [["K01"]])  # 拟合配置


def samples(
    start: int, count: int, duration_minutes: int
) -> list[EpisodeSample]:
    """构造历史开机样本。Args: start, count, duration_minutes。"""
    return [
        EpisodeSample(
            StartConditions(
                BASE + timedelta(days=day),
                ("K01",),
                180,
                {"K01": {METRIC_WORKSHOP_TEMP: 29.0}},
            ),
            duration_minutes,
        )
        for day in range(start, start + count)
    ]


def test_candidate_replaces_only_when_fresh_validation_error_improves() -> None:
    """验证仅当新验证集误差改善时才替换现网模型。"""
    historical = samples(0, 32, 10)
    first = fit_candidate(historical, SETTINGS, None)
    assert first.trained is not None
    incumbent = Incumbent(first.trained.artifact, BASE + timedelta(days=31))
    fresh = samples(32, 40, 30)
    result = fit_candidate(historical + fresh, SETTINGS, incumbent)

    assert result.trained is not None
    comparison = result.comparison
    assert comparison is not None
    assert result.trained.sample_count == 64
    assert comparison.sample_count == 8
    assert comparison.incumbent_mae == 20
    assert comparison.candidate_mae < comparison.incumbent_mae


def test_equal_error_retains_incumbent() -> None:
    """验证候选与现网误差相同时保留现网模型。"""
    historical = samples(0, 32, 10)
    first = fit_candidate(historical, SETTINGS, None)
    assert first.trained is not None
    result = fit_candidate(
        historical + samples(32, 10, 10),
        SETTINGS,
        Incumbent(first.trained.artifact, BASE + timedelta(days=31)),
    )
    assert result.trained is None
    assert result.comparison is not None
    assert result.comparison.candidate_mae == result.comparison.incumbent_mae


def test_candidate_comparison_uses_automatic_publication_inputs() -> None:
    """验证候选模型对比使用自动发布口径输入。"""

    def conditions(
        episode: EpisodeSample, supply_temp: float
    ) -> StartConditions:
        """构造带指定送风温度的开机条件。Args: episode, supply_temp。"""
        return replace(
            episode.conditions,
            readings={
                "K01": {
                    METRIC_WORKSHOP_TEMP: 29.0,
                    "supply_air_temp": supply_temp,
                }
            },
        )

    same_start = samples(0, 1, 30)[0]
    readings = [
        conditions(same_start, supply_temperature)
        for supply_temperature in (12.0, 28.0)
    ]
    matrix = [
        build_row(row, units=[UNIT], timezone=SETTINGS.timezone)
        for row in readings
    ]
    forest = DurationForest()
    forest.fit(matrix * 30, [5.0, 30.0] * 30, sample_weight=[1.0] * 60)
    legacy = seal(
        ModelBundle(
            feature_version=FEATURE_VERSION,
            feature_names=feature_names([UNIT]),
            units=(UNIT,),
            timezone=SETTINGS.timezone,
            half_life_days=SETTINGS.half_life_days,
            pooled=StagePair(ZeroClassifier(), forest),
            by_set={},
        )
    )
    blind = compare([same_start], legacy, legacy)
    with_history = compare(
        [replace(same_start, conditions=readings[0])], legacy, legacy
    )
    assert blind == with_history


def test_candidate_retains_if_mse_rises_even_when_mae_falls() -> None:
    """验证平均绝对误差下降但均方误差上升时不替换现网模型。"""
    historical = fit_candidate(samples(0, 32, 10), SETTINGS, None).trained
    alternative = fit_candidate(samples(0, 32, 12), SETTINGS, None).trained
    assert historical is not None
    assert alternative is not None

    validation = samples(32, 4, 13) + samples(36, 1, 1)
    metrics = compare(validation, historical.artifact, alternative.artifact)

    assert metrics.candidate_mae < metrics.incumbent_mae
    assert metrics.candidate_mse > metrics.incumbent_mse
    assert metrics.is_improved is False

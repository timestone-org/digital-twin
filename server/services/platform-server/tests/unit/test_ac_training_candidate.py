"""自动换版用相同真实标签比较已封存的模型。"""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

from platform_server.apps.hvac.modeling.candidate import (
    FitSettings,
    Incumbent,
    fit_candidate,
)
from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    StartConditions,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)

BASE = datetime(2026, 4, 1, tzinfo=UTC)
UNIT = RoomUnit("K01", {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(25))})
SETTINGS = FitSettings([UNIT], "Asia/Shanghai", 7, [["K01"]])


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

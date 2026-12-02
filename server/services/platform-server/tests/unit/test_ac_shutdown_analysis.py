"""停机分析只使用连续、同一达标口径的历史证据。"""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.services.ac_shutdown_analysis import (
    analyze,
    observe_shutdowns,
)
from platform_server.apps.hvac.services.ac_startup_rules import Frame

TARGET = datetime(2026, 6, 30, 10, tzinfo=UTC)
UNIT = RoomUnit("K01", {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(25))})


def episode(day: int, minutes: int) -> list[Frame]:
    """造有明确运行至全停转变及一次越界的观测。Args: day, minutes。"""
    start = TARGET - timedelta(days=day)
    return [
        Frame(
            start + timedelta(minutes=offset),
            frozenset({"K01"}) if offset < 0 else frozenset(),
            True,
            offset < minutes,
            {
                "K01": {
                    METRIC_WORKSHOP_TEMP: 24 if offset < minutes else 26,
                    METRIC_FAN_FREQUENCY: 25 if offset < 0 else 0,
                    METRIC_WORKSHOP_HUMIDITY: 60,
                }
            },
        )
        for offset in range(-1, minutes + 1)
    ]


def test_recommends_conservative_time_from_observed_shutdowns() -> None:
    result = analyze(
        episode(4, 9) + episode(3, 12) + episode(2, 15),
        [UNIT],
        TARGET,
        timezone="Asia/Shanghai",
        margin_minutes=2,
    )

    assert result.sample_count == 3
    assert result.observed_minutes == 8
    assert result.advance_minutes == 6
    assert result.recommended_shutdown_at == TARGET - timedelta(minutes=6)


def test_gap_and_unconfirmed_first_off_do_not_create_long_samples() -> None:
    found = episode(4, 9)
    result = analyze(
        found[:2] + found[3:] + episode(3, 10)[1:],
        [UNIT],
        TARGET,
        timezone="Asia/Shanghai",
        margin_minutes=0,
    )

    assert result.sample_count == 1
    assert result.recommended_shutdown_at is None


def test_shutdown_observation_keeps_the_previous_running_frame() -> None:
    frames = episode(4, 9)
    observed = observe_shutdowns(frames, [UNIT], timezone="Asia/Shanghai")
    assert len(observed) == 1
    sample = observed[0]
    assert sample.started_at == frames[1].ts
    assert sample.preceding == frames[0]
    assert sample.hold_minutes == 8

"""关机事件判定规则、快照指纹与分片/日增量时间窗的单元测试。"""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.seasons import WinterPeriod
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownExtractionRules,
    extract_shutdown_episodes,
    restore_shutdown_configuration,
    shutdown_daily_range,
    shutdown_fingerprint,
    shutdown_shard_range,
    shutdown_snapshot,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    ExtractionRules,
    Frame,
)
from platform_server.apps.hvac.shutdowns import (
    DEFAULT_SHUTDOWN_LOSS_CAP_MINUTES,
    SHUTDOWN_OUTCOME_DATA_GAP,
    SHUTDOWN_OUTCOME_PRE_NONCOMPLIANT,
    SHUTDOWN_OUTCOME_RESTARTED,
    SHUTDOWN_OUTCOME_TIMEOUT,
    SHUTDOWN_OUTCOME_UNASSESSED,
    SHUTDOWN_OUTCOME_USABLE,
)

BASE = datetime(2026, 8, 1, 1, 0, tzinfo=UTC)
TZ = "Asia/Shanghai"


def _units(
    *,
    has_limits: bool = True,
    winter_bands: dict[str, MetricBand] | None = None,
    winter_period: WinterPeriod | None = None,
) -> list[RoomUnit]:
    bands = (
        {
            METRIC_WORKSHOP_TEMP: MetricBand(Decimal(18), Decimal(26)),
            METRIC_WORKSHOP_HUMIDITY: MetricBand(Decimal(40), Decimal(65)),
        }
        if has_limits
        else {}
    )
    return [
        RoomUnit(
            serial,
            bands,
            winter_bands=winter_bands or {},
            winter_period=winter_period,
        )
        for serial in ("K01", "K02")
    ]


def _frame(
    minute: int,
    *,
    running: tuple[str, ...] = (),
    temperature: float = 23.0,
    humidity: float | None = 55.0,
    is_valid: bool = True,
) -> Frame:
    fan = 30.0 if running else 0.0
    readings = {
        serial: {
            METRIC_FAN_FREQUENCY: fan if serial in running else 0.0,
            METRIC_WORKSHOP_TEMP: temperature,
            METRIC_WORKSHOP_HUMIDITY: humidity,
        }
        for serial in ("K01", "K02")
    }
    return Frame(
        ts=BASE + timedelta(minutes=minute),
        running=frozenset(running),
        readings=readings,
        is_valid=is_valid,
        is_compliant=True,
    )


def test_shutdown_rules_validation_and_snapshot_roundtrip() -> None:
    rules = ShutdownExtractionRules()
    assert rules.loss_cap_minutes == DEFAULT_SHUTDOWN_LOSS_CAP_MINUTES
    with pytest.raises(ValueError, match="正整数"):
        ShutdownExtractionRules(loss_cap_minutes=0)
    assert (
        rules.fingerprint()
        != ShutdownExtractionRules(loss_cap_minutes=360).fingerprint()
    )

    startup_rules = ExtractionRules()
    config = RoomConfiguration(
        units=tuple(BoundUnit(unit, f"KT_{unit.serial}") for unit in _units()),
        members=("K01", "K02"),
        timezone=TZ,
        rules_fingerprint=startup_rules.fingerprint(),
        rules=startup_rules,
    )
    snap = shutdown_snapshot(config, rules)
    restored_config, restored_rules = restore_shutdown_configuration(snap)
    assert restored_rules == rules
    assert restored_config.members == ("K01", "K02")
    assert shutdown_fingerprint(config, rules) == shutdown_fingerprint(
        restored_config, restored_rules
    )


def test_shutdown_shard_and_daily_ranges_extend_by_cap_and_trend() -> None:
    rules = ShutdownExtractionRules(
        loss_cap_minutes=720, trend_lookback_minutes=5
    )
    shard = shutdown_shard_range(
        "2026-08",
        window_start=datetime(2026, 8, 2, tzinfo=UTC),
        window_end=datetime(2026, 8, 10, tzinfo=UTC),
        rules=rules,
    )
    assert shard.read_start == shard.write_start - timedelta(minutes=6)
    assert shard.read_end == shard.write_end + timedelta(minutes=721)

    daily = shutdown_daily_range(
        datetime(2026, 8, 5, tzinfo=UTC),
        datetime(2026, 8, 6, tzinfo=UTC),
        rules=rules,
    )
    assert daily.write_start == datetime(2026, 8, 4, 12, 0, tzinfo=UTC)
    assert daily.read_start == daily.write_start - timedelta(minutes=6)
    assert daily.read_end == daily.write_end + timedelta(minutes=721)


def test_extract_usable_with_trend_and_zero_minute_instant_loss() -> None:
    frames = [
        _frame(
            m,
            running=("K01", "K02"),
            temperature=22.0 + m * 0.2,
            humidity=55.0,
        )
        for m in range(6)
    ]
    frames.extend(
        [
            _frame(6, temperature=24.0),
            _frame(7, temperature=25.0),
            _frame(8, temperature=28.0),
            _frame(12, running=("K01",), temperature=24.0),
            _frame(13, temperature=29.0),
        ]
    )
    episodes = extract_shutdown_episodes(
        frames, units=_units(), timezone=TZ, rules=ShutdownExtractionRules()
    )
    assert len(episodes) == 2

    first, second = episodes
    assert first.outcome == SHUTDOWN_OUTCOME_USABLE
    assert first.loss_minutes == 2
    assert first.hold_minutes == 1
    assert first.running_set == ("K01", "K02")
    assert first.temp_slope_5m == pytest.approx(0.2)
    assert first.humidity_slope_5m == pytest.approx(0.0)

    assert second.outcome == SHUTDOWN_OUTCOME_USABLE
    assert second.loss_minutes == 0
    assert second.hold_minutes == 0
    assert second.lost_at == second.started_at
    assert second.temp_slope_5m is None


def test_extract_pre_noncompliant_restarted_timeout_and_data_gap() -> None:
    rules = ShutdownExtractionRules(loss_cap_minutes=3)
    frames = [
        _frame(0, running=("K01",), temperature=29.0),
        _frame(1, temperature=29.0),
        _frame(3, running=("K01",), temperature=23.0),
        _frame(4, temperature=23.0),
        _frame(5, temperature=23.0),
        _frame(6, running=("K01",), temperature=23.0),
        _frame(7, temperature=23.0),
        _frame(8, temperature=23.0),
        _frame(9, temperature=23.0),
        _frame(10, temperature=23.0),
        _frame(12, running=("K02",), temperature=23.0),
        _frame(13, temperature=23.0),
        _frame(15, temperature=23.0),
    ]
    episodes = extract_shutdown_episodes(
        frames, units=_units(), timezone=TZ, rules=rules
    )
    assert [ep.outcome for ep in episodes] == [
        SHUTDOWN_OUTCOME_PRE_NONCOMPLIANT,
        SHUTDOWN_OUTCOME_RESTARTED,
        SHUTDOWN_OUTCOME_TIMEOUT,
        SHUTDOWN_OUTCOME_DATA_GAP,
    ]
    assert [ep.loss_minutes for ep in episodes] == [None, None, None, None]
    assert [ep.hold_minutes for ep in episodes] == [0, 1, 3, 0]


def test_extract_unassessed_when_no_limits_or_season_boundary_crossed() -> None:
    frames = [_frame(0, running=("K01",)), _frame(1, temperature=23.0)]
    no_limits = extract_shutdown_episodes(
        frames,
        units=_units(has_limits=False),
        timezone=TZ,
        rules=ShutdownExtractionRules(),
    )
    assert len(no_limits) == 1
    assert no_limits[0].outcome == SHUTDOWN_OUTCOME_UNASSESSED
    assert no_limits[0].hold_minutes is None

    # 2026-11-14 23:59 Asia/Shanghai -> 2026-11-15 00:00 enters winter period
    winter_start = datetime(2026, 11, 14, 15, 58, tzinfo=UTC)
    units = _units(
        winter_bands={
            METRIC_WORKSHOP_TEMP: MetricBand(Decimal(16), Decimal(24))
        },
        winter_period=WinterPeriod(start="11-15", end="03-15"),
    )
    boundary_frames = [
        Frame(
            ts=winter_start + timedelta(minutes=offset),
            running=frozenset({"K01"}) if offset == 0 else frozenset(),
            readings={
                serial: {
                    METRIC_FAN_FREQUENCY: 30.0 if offset == 0 else 0.0,
                    METRIC_WORKSHOP_TEMP: 22.0,
                    METRIC_WORKSHOP_HUMIDITY: 55.0,
                }
                for serial in ("K01", "K02")
            },
            is_valid=True,
            is_compliant=True,
        )
        for offset in range(3)
    ]
    crossed = extract_shutdown_episodes(
        boundary_frames,
        units=units,
        timezone=TZ,
        rules=ShutdownExtractionRules(),
    )
    assert len(crossed) == 1
    assert crossed[0].outcome == SHUTDOWN_OUTCOME_UNASSESSED


def test_extract_rejects_non_monotonic_frames_and_leaves_open_episode() -> None:
    with pytest.raises(ValueError, match="严格升序"):
        extract_shutdown_episodes(
            [_frame(2), _frame(2)],
            units=_units(),
            timezone=TZ,
            rules=ShutdownExtractionRules(),
        )
    open_only = extract_shutdown_episodes(
        [_frame(0, running=("K01",)), _frame(1, temperature=23.0)],
        units=_units(),
        timezone=TZ,
        rules=ShutdownExtractionRules(loss_cap_minutes=10),
    )
    assert open_only == []

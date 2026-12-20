"""停机分析只使用连续、同一达标口径的历史证据。"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from integration.legacy_hvac.shutdown_analysis import analyze

from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.seasons import WinterPeriod
from platform_server.apps.hvac.services.ac_shutdown_analysis import (
    ShutdownObserver,
    observe_shutdowns,
)
from platform_server.apps.hvac.services.ac_source_reader import SourceRow
from platform_server.apps.hvac.services.ac_startup_frames import build_frames
from platform_server.apps.hvac.services.ac_startup_rules import Frame

TARGET = datetime(2026, 6, 30, 10, tzinfo=UTC)  # 单测目标停机参考时刻
UNIT = RoomUnit(  # 单测标准机组配置
    "K01", {METRIC_WORKSHOP_TEMP: MetricBand(None, Decimal(25))}
)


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
    """验证基于历史停机观测输出保守的提前关机建议。"""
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
    """验证存在缺口或首帧未确认停机时不生成长停机样本。"""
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
    """验证停机观测保留前一运行帧作为关机前工况。"""
    frames = episode(4, 9)
    observed = observe_shutdowns(frames, [UNIT], timezone="Asia/Shanghai")
    assert len(observed) == 1
    sample = observed[0]
    assert sample.started_at == frames[1].ts
    assert sample.preceding == frames[0]
    assert sample.hold_minutes == 8


def test_first_loss_requires_continuous_confirmed_crossing() -> None:
    """验证首次失标时长仅在连续确认越界时成立。"""
    complete = episode(4, 9)
    missing = episode(3, 7)
    already_outside = episode(2, 0)
    already_outside[0] = replace(
        already_outside[0],
        is_compliant=False,
        readings={
            "K01": {
                **already_outside[0].readings["K01"],
                METRIC_WORKSHOP_TEMP: 27,
            }
        },
    )
    samples = observe_shutdowns(
        complete + missing[:3] + missing[4:] + already_outside + episode(1, 0),
        [UNIT],
        timezone="Asia/Shanghai",
    )
    assert [sample.loss_minutes for sample in samples] == [9, None, None, 0]


def test_reopening_and_season_boundary_censor_loss() -> None:
    """验证重新开机与跨季节边界会截尾失标时长。"""
    frames = episode(2, 5)
    reopened = replace(frames[4], running=frozenset({"K01"}))
    changed = replace(
        UNIT, winter_period=WinterPeriod("07-01", "07-30"), winter_bands={}
    )
    boundary = datetime(2026, 6, 30, 23, 56, tzinfo=UTC)
    crossing = [
        replace(frame, ts=boundary + timedelta(minutes=i))
        for i, frame in enumerate(frames)
    ]
    observed = observe_shutdowns(
        [*frames[:4], reopened], [UNIT], timezone="UTC"
    )
    seasonal = observe_shutdowns(crossing, [changed], timezone="UTC")
    assert len(observed) == len(seasonal) == 1
    assert observed[0].hold_minutes == seasonal[0].hold_minutes == 2
    assert observed[0].loss_minutes is None
    assert seasonal[0].loss_minutes is None


def test_peer_loss_and_missing_room_measurement_have_different_labels() -> None:
    """验证同房已停机组先失标与房间测值缺失产生不同截尾结果。"""
    peer = replace(UNIT, serial="K02")
    base = episode(1, 5)
    rows = [SourceRow(frame.ts, dict(frame.readings["K01"])) for frame in base]
    peer_rows = [
        SourceRow(
            row.ts,
            {
                **row.values,
                METRIC_FAN_FREQUENCY: 0,
                METRIC_WORKSHOP_TEMP: 27 if i >= 3 else 24,
            },
        )
        for i, row in enumerate(rows)
    ]
    units = [UNIT, peer]
    frames = build_frames(units, {"K01": rows, "K02": peer_rows})
    [observed] = observe_shutdowns(frames, units, timezone="UTC")
    assert observed.preceding.running == {"K01"}
    assert observed.hold_minutes == 1
    assert observed.loss_minutes == 2
    peer_rows[2].values[METRIC_WORKSHOP_HUMIDITY] = None
    interrupted = build_frames(units, {"K01": rows, "K02": peer_rows})
    [censored] = observe_shutdowns(interrupted, units, timezone="UTC")
    assert censored.hold_minutes == 0
    assert censored.loss_minutes is None


def test_shutdown_crossing_chunk_boundary_is_measured_once() -> None:
    """验证跨数据分块的停机失标仅被计量一次且中断时置空。"""
    frames = episode(1, 9)
    for boundary in range(1, len(frames)):
        observer = ShutdownObserver([UNIT], "Asia/Shanghai")
        observer.feed(frames[:boundary])
        observer.feed(frames[boundary:])
        assert [row.loss_minutes for row in observer.observed] == [9]
    interrupted = ShutdownObserver([UNIT], "Asia/Shanghai")
    interrupted.feed(frames[:3])
    interrupted.feed(frames[4:])
    assert [row.loss_minutes for row in interrupted.observed] == [None]

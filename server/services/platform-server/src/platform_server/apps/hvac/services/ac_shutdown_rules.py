"""关机事件的判定规则与配置指纹 —— 纯函数，不碰数据库也不碰外库。

与现有 `ac_shutdown_analysis.ShutdownObserver` 同口径：房间由至少一台运行切为
全房停机时开启一次关机事件，按停机时刻固定的季节达标范围连续观测首次越界。
"""

import hashlib
import math
from collections import deque
from collections.abc import Iterator, Sequence
from dataclasses import asdict, dataclass, fields
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import TypeAdapter

from platform_server.apps.hvac.models import AcShutdownBatch
from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    RoomUnit,
)
from platform_server.apps.hvac.schemas.ac_configuration import (
    RoomConfigurationSnapshot,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
    bands_of,
    room_unit,
    snapshot_fingerprint,
    unit_snapshot,
)
from platform_server.apps.hvac.services.ac_shutdown_trend import shutdown_trend
from platform_server.apps.hvac.services.ac_startup_rules import (
    ExtractionRules,
    Frame,
    Readings,
)
from platform_server.apps.hvac.services.ac_startup_shards import (
    ExtractRange,
    ShardRange,
    month_start,
    next_month_start,
)
from platform_server.apps.hvac.shutdowns import (
    DEFAULT_SHUTDOWN_LOSS_CAP_MINUTES,
    DEFAULT_SHUTDOWN_TREND_LOOKBACK_MINUTES,
    SHUTDOWN_OUTCOME_DATA_GAP,
    SHUTDOWN_OUTCOME_PRE_NONCOMPLIANT,
    SHUTDOWN_OUTCOME_RESTARTED,
    SHUTDOWN_OUTCOME_TIMEOUT,
    SHUTDOWN_OUTCOME_UNASSESSED,
    SHUTDOWN_OUTCOME_USABLE,
)

SHUTDOWN_LOGIC_VERSION = 1
_ONE_MINUTE = timedelta(minutes=1)


@dataclass(frozen=True)
class ShutdownExtractionRules:
    """关机事件抽取参数。取值变化后指纹变化，页面提醒重算。"""

    loss_cap_minutes: int = DEFAULT_SHUTDOWN_LOSS_CAP_MINUTES
    trend_lookback_minutes: int = DEFAULT_SHUTDOWN_TREND_LOOKBACK_MINUTES

    def __post_init__(self) -> None:
        for item in fields(self):
            value = getattr(self, item.name)
            if isinstance(value, bool):
                continue
            if value < 1:
                raise ValueError(f"{item.name} 必须是正整数")

    def fingerprint(self) -> str:
        """关机规则指纹：版本 + 全部参数排序摘要。"""
        parts = [f"shutdown_logic_version={SHUTDOWN_LOGIC_VERSION}"]
        parts.extend(
            f"{item.name}={getattr(self, item.name)}"
            for item in sorted(fields(self), key=lambda field: field.name)
        )
        return hashlib.sha256("|".join(parts).encode()).hexdigest()


@dataclass(frozen=True)
class ShutdownEpisode:
    """一次全房关机事件的判定结果。"""

    started_at: datetime
    running_set: tuple[str, ...]
    lost_at: datetime | None
    loss_minutes: int | None
    hold_minutes: int | None
    outcome: str
    readings: Readings
    temp_slope_5m: float | None = None
    humidity_slope_5m: float | None = None


def shutdown_snapshot(
    configuration: RoomConfiguration, rules: ShutdownExtractionRules
) -> dict[str, object]:
    """序列化关机批次使用的房间与规则快照。Args: configuration, rules。"""
    return RoomConfigurationSnapshot(
        units=[unit_snapshot(bound) for bound in configuration.units],
        members=list(configuration.members),
        timezone=configuration.timezone,
        rules_fingerprint=rules.fingerprint(),
        rules=asdict(rules),
    ).model_dump(mode="json")


def shutdown_snapshot_and_fingerprint(
    configuration: RoomConfiguration, rules: ShutdownExtractionRules
) -> tuple[dict[str, object], str]:
    """一次序列化产出关机批次快照及其稳定指纹。Args: configuration, rules。"""
    snap = shutdown_snapshot(configuration, rules)
    return snap, snapshot_fingerprint(snap)


def shutdown_fingerprint(
    configuration: RoomConfiguration, rules: ShutdownExtractionRules
) -> str:
    """计算关机批次配置指纹。Args: configuration, rules。"""
    return shutdown_snapshot_and_fingerprint(configuration, rules)[1]


def restore_shutdown_configuration(
    raw: dict[str, object],
) -> tuple[RoomConfiguration, ShutdownExtractionRules]:
    """从关机批次快照恢复房间配置与关机规则。Args: raw。"""
    stored = RoomConfigurationSnapshot.model_validate(raw)
    rules = TypeAdapter(ShutdownExtractionRules).validate_python(stored.rules)
    default_startup = ExtractionRules()
    configuration = RoomConfiguration(
        units=tuple(
            BoundUnit(
                room_unit(unit.serial, bands_of(unit.non_winter), unit.winter),
                unit.source_object,
            )
            for unit in stored.units
        ),
        members=tuple(stored.members),
        timezone=stored.timezone,
        rules_fingerprint=default_startup.fingerprint(),
        rules=default_startup,
    )
    return configuration, rules


def read_shutdown_batch_configuration(
    batch: AcShutdownBatch,
) -> RoomConfiguration | None:
    """读取关机批次保存的房间快照用于读侧展示。Args: batch。"""
    if batch.configuration_snapshot is None:
        return None
    try:
        configuration, _ = restore_shutdown_configuration(
            batch.configuration_snapshot
        )
        ZoneInfo(configuration.timezone)
    except (ValueError, ZoneInfoNotFoundError):
        return None
    return configuration


def shutdown_shard_range(
    month: str,
    *,
    window_start: datetime,
    window_end: datetime,
    rules: ShutdownExtractionRules,
) -> ShardRange:
    """计算一个月度关机分片的归属区间与双向越界取数区间。

    Args: month, window_start, window_end, rules。
    """
    start = month_start(month)
    write_start = max(start, window_start)
    write_end = min(next_month_start(start), window_end)
    lookback = rules.trend_lookback_minutes + 1
    lookahead = rules.loss_cap_minutes + 1
    return ShardRange(
        month=month,
        write_start=write_start,
        write_end=write_end,
        read_start=write_start - timedelta(minutes=lookback),
        read_end=write_end + timedelta(minutes=lookahead),
    )


def shutdown_daily_range(
    day_start: datetime,
    day_end: datetime,
    *,
    rules: ShutdownExtractionRules,
) -> ExtractRange:
    """计算一天关机日增量的归属区间（向左回退失标上限重判跨午夜事件）。

    Args: day_start, day_end, rules。
    """
    lookback = rules.trend_lookback_minutes + 1
    lookahead = rules.loss_cap_minutes + 1
    write_start = day_start - timedelta(minutes=rules.loss_cap_minutes)
    return ExtractRange(
        write_start=write_start,
        write_end=day_end,
        read_start=write_start - timedelta(minutes=lookback),
        read_end=day_end + timedelta(minutes=lookahead),
    )


def extract_shutdown_episodes(
    frames: Sequence[Frame],
    *,
    units: Sequence[RoomUnit],
    timezone: str,
    rules: ShutdownExtractionRules,
) -> list[ShutdownEpisode]:
    """从按时刻升序的帧序列抽出全部已闭合的关机事件。

    ⚠ 序列末尾仍未闭环的事件不产出，由调用方按 `loss_cap_minutes` 向后越界
    取数并在日增量窗口回退重判。
    Args: frames, units, timezone, rules。
    """
    machine = _ShutdownMachine(units, timezone, rules)
    for minute in _minutes(frames):
        machine.step(minute)
    return machine.episodes


@dataclass(frozen=True)
class _Minute:
    ts: datetime
    frame: Frame | None


def _minutes(frames: Sequence[Frame]) -> Iterator[_Minute]:
    previous: datetime | None = None
    for frame in frames:
        if previous is not None:
            if frame.ts <= previous:
                raise ValueError("帧序列必须按时刻严格升序")
            cursor = previous + _ONE_MINUTE
            while cursor < frame.ts:
                yield _Minute(ts=cursor, frame=None)
                cursor += _ONE_MINUTE
        yield _Minute(ts=frame.ts, frame=frame)
        previous = frame.ts


@dataclass
class _OpenShutdown:
    started_at: datetime
    running_set: tuple[str, ...]
    readings: Readings
    bands: list[RoomUnit]
    temp_slope_5m: float | None
    humidity_slope_5m: float | None
    hold_minutes: int = 0


class _ShutdownMachine:
    """全房停机到首次失标的状态机。"""

    def __init__(
        self,
        units: Sequence[RoomUnit],
        timezone: str,
        rules: ShutdownExtractionRules,
    ) -> None:
        self._units = list(units)
        self._timezone = timezone
        self._rules = rules
        self.episodes: list[ShutdownEpisode] = []
        self._previous: Frame | None = None
        self._recent: deque[Frame] = deque(
            maxlen=rules.trend_lookback_minutes + 1
        )
        self._open: _OpenShutdown | None = None

    def step(self, minute: _Minute) -> None:
        """推进一分钟。Args: minute。"""
        frame = minute.frame
        if self._open is not None:
            self._advance_open(self._open, frame)
            return
        if frame is None or not _has_observations(frame):
            self._reset_idle()
            return
        if frame.running:
            self._record_running(frame)
            return
        self._maybe_start(frame)

    def _advance_open(self, active: _OpenShutdown, frame: Frame | None) -> None:
        if frame is None or not _has_observations(frame):
            self._close(active, SHUTDOWN_OUTCOME_DATA_GAP, active.hold_minutes)
            self._reset_idle()
            return
        if frame.running:
            self._close(active, SHUTDOWN_OUTCOME_RESTARTED, active.hold_minutes)
            self._open = None
            self._recent.clear()
            self._record_running(frame)
            return
        self._step_all_off(active, frame)

    def _step_all_off(self, active: _OpenShutdown, frame: Frame) -> None:
        if not _is_comparable(
            self._units, active.bands, frame.ts, self._timezone
        ):
            self._close(active, SHUTDOWN_OUTCOME_UNASSESSED, None)
            self._reset_after_off(frame)
            return
        elapsed = int((frame.ts - active.started_at) // _ONE_MINUTE)
        if not _in_band(frame, active.bands):
            self._close(
                active,
                SHUTDOWN_OUTCOME_USABLE,
                active.hold_minutes,
                lost_at=frame.ts,
                loss_minutes=elapsed,
            )
            self._reset_after_off(frame)
            return
        active.hold_minutes = elapsed
        if elapsed >= self._rules.loss_cap_minutes:
            self._close(active, SHUTDOWN_OUTCOME_TIMEOUT, elapsed)
            self._reset_after_off(frame)
            return
        self._previous = frame

    def _maybe_start(self, frame: Frame) -> None:
        previous = self._previous
        if (
            previous is not None
            and previous.running
            and frame.ts - previous.ts == _ONE_MINUTE
        ):
            self._open_from(previous, frame)
        self._previous = frame
        self._recent.clear()

    def _open_from(self, previous: Frame, current: Frame) -> None:
        trend = shutdown_trend(
            list(self._recent),
            self._units,
            previous.running,
            timezone=self._timezone,
        )
        temp_slope = trend[0] if trend is not None else None
        hum_slope = trend[1] if trend is not None else None
        bands = [unit.at(current.ts, self._timezone) for unit in self._units]
        candidate = _OpenShutdown(
            started_at=current.ts,
            running_set=tuple(sorted(previous.running)),
            readings=previous.readings,
            bands=bands,
            temp_slope_5m=temp_slope,
            humidity_slope_5m=hum_slope,
        )
        if (
            not any(unit.bands for unit in bands)
            or not _is_comparable(
                self._units, bands, previous.ts, self._timezone
            )
            or not _is_comparable(
                self._units, bands, current.ts, self._timezone
            )
        ):
            self._close(candidate, SHUTDOWN_OUTCOME_UNASSESSED, None)
            return
        if not _in_band(previous, bands):
            self._close(candidate, SHUTDOWN_OUTCOME_PRE_NONCOMPLIANT, 0)
            return
        if not _in_band(current, bands):
            self._close(
                candidate,
                SHUTDOWN_OUTCOME_USABLE,
                0,
                lost_at=current.ts,
                loss_minutes=0,
            )
            return
        self._open = candidate

    def _close(
        self,
        active: _OpenShutdown,
        outcome: str,
        hold_minutes: int | None,
        *,
        lost_at: datetime | None = None,
        loss_minutes: int | None = None,
    ) -> None:
        self.episodes.append(
            ShutdownEpisode(
                started_at=active.started_at,
                running_set=active.running_set,
                lost_at=lost_at,
                loss_minutes=loss_minutes,
                hold_minutes=hold_minutes,
                outcome=outcome,
                readings=active.readings,
                temp_slope_5m=active.temp_slope_5m,
                humidity_slope_5m=active.humidity_slope_5m,
            )
        )

    def _record_running(self, frame: Frame) -> None:
        if (
            self._previous is not None
            and frame.ts - self._previous.ts != _ONE_MINUTE
        ):
            self._recent.clear()
        self._recent.append(frame)
        self._previous = frame

    def _reset_idle(self) -> None:
        self._open = None
        self._previous = None
        self._recent.clear()

    def _reset_after_off(self, frame: Frame) -> None:
        self._open = None
        self._previous = frame
        self._recent.clear()


def _in_band(frame: Frame, bands: Sequence[RoomUnit]) -> bool:
    return all(
        unit.is_in_band(frame.readings.get(unit.serial, {})) for unit in bands
    )


def _has_observations(frame: Frame) -> bool:
    return frame.is_valid and all(
        _in_observed_range(values.get(METRIC_FAN_FREQUENCY))
        and _in_observed_range(
            values.get(METRIC_WORKSHOP_HUMIDITY), maximum=100
        )
        for values in frame.readings.values()
    )


def _in_observed_range(
    value: float | None, *, maximum: int | None = None
) -> bool:
    return (
        value is not None
        and math.isfinite(value)
        and value >= 0
        and (maximum is None or value <= maximum)
    )


def _is_comparable(
    units: Sequence[RoomUnit],
    expected: Sequence[RoomUnit],
    at: datetime,
    timezone: str,
) -> bool:
    return all(
        unit.at(at, timezone) == fixed
        for unit, fixed in zip(units, expected, strict=True)
    )

"""提供基于历史全停观测的提前关机建议计算能力。"""

import asyncio
import math
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Literal

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import ac_model_crud
from platform_server.apps.hvac.errors import ModelNotFound, SourceUnavailable
from platform_server.apps.hvac.prediction_modes import require_shutdown
from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    RoomUnit,
)
from platform_server.apps.hvac.schemas.ac_data import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_frames import (
    DECISION_METRICS,
    build_frames,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    ExtractionRules,
    Frame,
)
from platform_server.apps.hvac.services.sessions import Sessions

_MINUTE = timedelta(minutes=1)  # 一分钟时间跨度
_MIN_SAMPLES = 3  # 建议所需最小样本数
_SOURCE_BUDGET_S = 10  # 外部读取时间预算（秒）
_MAX_ADVANCE_MINUTES = 180  # 最大提前关机分钟数

ShutdownStatus = Literal[
    "recommended",
    "insufficient_samples",
    "no_compliance",
    "no_advance",
    "incomplete_sources",
]


@dataclass(frozen=True)
class ShutdownObservation:
    """一次全停及其可证明达标的持续时间。"""

    started_at: datetime
    preceding: Frame
    hold_minutes: int = 0
    loss_minutes: int | None = None

    def with_loss_at(self, at: datetime) -> "ShutdownObservation":
        """记录连续全停序列的首次越界。Args: at。"""
        return replace(self, loss_minutes=(at - self.started_at) // _MINUTE)


class ShutdownObserver:
    """跨分段延续同一次连续全停的观测。"""

    def __init__(
        self,
        units: Sequence[RoomUnit],
        timezone: str,
        expected: Sequence[RoomUnit] | None = None,
    ) -> None:
        """初始化全停观测器。Args: units, timezone, expected。"""
        self.units = units
        self.timezone = timezone
        self.expected = expected
        self.bands: Sequence[RoomUnit] = ()
        self.active: ShutdownObservation | None = None
        self.previous: Frame | None = None
        self.observed: list[ShutdownObservation] = []

    def feed(self, frames: Sequence[Frame]) -> None:
        """按时序接入新的一段，跨段亦检查真实分钟间隔。Args: frames。"""
        for frame in frames:
            if self.previous is not None:
                self._observe(self.previous, frame)
            self.previous = frame

    def _observe(self, previous: Frame, frame: Frame) -> None:
        """根据相邻帧推进当前全停观测状态。Args: previous, frame。"""
        if not _is_contiguous_stop(previous, frame):
            self.active = None
            return
        if previous.running and _has_observations(previous):
            self.bands = (
                self.expected
                if self.expected is not None
                else [unit.at(frame.ts, self.timezone) for unit in self.units]
            )
            if not any(unit.bands for unit in self.bands) or not _is_comparable(
                self.units, self.bands, frame.ts, self.timezone
            ):
                return
            self.active = ShutdownObservation(
                started_at=frame.ts, preceding=previous
            )
            self.observed.append(self.active)
        if self.active is None:
            return
        if not _is_comparable(self.units, self.bands, frame.ts, self.timezone):
            self.active = None
            return
        if not _in_band(frame, self.bands):
            if _in_band(self.active.preceding, self.bands) and _is_comparable(
                self.units, self.bands, self.active.preceding.ts, self.timezone
            ):
                self.observed[-1] = self.active.with_loss_at(frame.ts)
            self.active = None
            return
        self.active = replace(
            self.active,
            hold_minutes=(frame.ts - self.active.started_at) // _MINUTE,
        )
        self.observed[-1] = self.active


def observe_shutdowns(
    frames: Sequence[Frame],
    units: Sequence[RoomUnit],
    *,
    timezone: str,
    expected: Sequence[RoomUnit] | None = None,
) -> list[ShutdownObservation]:
    """以全停时的达标范围观测维持时长。

    Args: frames, units, timezone, expected。
    """
    observer = ShutdownObserver(units, timezone, expected)
    observer.feed(frames)
    return observer.observed


def _in_band(frame: Frame, bands: Sequence[RoomUnit]) -> bool:
    """核对全房在指定范围内的温湿度。Args: frame, bands。"""
    return all(
        unit.is_in_band(frame.readings.get(unit.serial, {})) for unit in bands
    )


def _is_contiguous_stop(previous: Frame, current: Frame) -> bool:
    """连续且可信的停机帧。Args: previous, current。"""
    return (
        _has_observations(current)
        and not current.running
        and current.ts - previous.ts == _MINUTE
    )


def _has_observations(frame: Frame) -> bool:
    """判断帧内全部机组的必要观测值是否有效。Args: frame。"""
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
    """判断观测数值是否有限且处于合理范围。Args: value, maximum。"""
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
    """校验指定时刻的机组配置是否与预期一致。

    Args: units, expected, at, timezone。
    """
    return all(
        unit.at(at, timezone) == fixed
        for unit, fixed in zip(units, expected, strict=True)
    )


async def read_shutdown_frames(
    reader: AcSourceReader,
    configuration: RoomConfiguration,
    window: TimeWindow,
    *,
    columns: Sequence[str] = DECISION_METRICS,
) -> list[Frame]:
    """在有限窗口读连续观察帧。Args: reader, configuration, window, columns。"""
    cap = (window.end - window.start) // _MINUTE + 2
    try:
        async with asyncio.timeout(_SOURCE_BUDGET_S):
            rows = {
                bound.unit.serial: await reader.fetch_samples(
                    source_object=bound.source_object,
                    columns=columns,
                    window=window,
                    row_limit=cap,
                )
                for bound in configuration.units
            }
    except TimeoutError as error:
        raise SourceUnavailable("停机分析读取历史数据超时") from error
    if any(
        len(found) >= cap or len({row.ts for row in found}) != len(found)
        for found in rows.values()
    ):
        raise SourceUnavailable("停机分析读取到重复或截断的历史数据")
    return build_frames(
        [bound.unit for bound in configuration.units],
        rows,
        timezone=reader.timezone,
    )


@dataclass(frozen=True)
class ShutdownAnalysis:
    """结论、样本数及最后确认达标的保守分钟数。"""

    status: ShutdownStatus
    sample_count: int = 0
    observed_minutes: int | None = None
    advance_minutes: int | None = None
    recommended_shutdown_at: datetime | None = None
    workflow_model_version_id: uuid.UUID | None = None


@dataclass(frozen=True)
class ShutdownQuery:
    """目标达标时刻和历史分析窗口。"""

    target_at: datetime
    lookback_days: int
    margin_minutes: int
    serial: str | None = None


@dataclass(frozen=True)
class _Target:
    """描述单次提前关机估计的目标时刻与约束参数。"""

    at: datetime
    timezone: str
    margin_minutes: int
    serial: str | None = None


def analyze(
    frames: Sequence[Frame],
    units: Sequence[RoomUnit],
    target_at: datetime,
    *,
    timezone: str,
    margin_minutes: int,
) -> ShutdownAnalysis:
    """根据同一达标范围内的停机历史样本计算提前关机建议。

    Args: frames, units, target_at, timezone, margin_minutes。
    """
    return _estimate(
        frames, units, _Target(target_at, timezone, margin_minutes)
    )


def _estimate(
    frames: Sequence[Frame],
    units: Sequence[RoomUnit],
    target: _Target,
) -> ShutdownAnalysis:
    """按可比工况估计保守下界。Args: frames, units, target。"""
    expected = [unit.at(target.at, target.timezone) for unit in units]
    if not any(unit.bands for unit in expected):
        return ShutdownAnalysis("no_compliance")
    durations = sorted(
        row.hold_minutes
        for row in observe_shutdowns(
            frames, units, timezone=target.timezone, expected=expected
        )
        if target.serial is None
        or row.preceding.running == frozenset((target.serial,))
    )
    count = len(durations)
    if count < _MIN_SAMPLES:
        return ShutdownAnalysis("insufficient_samples", sample_count=count)
    observed = durations[(count - 1) // 10]
    advance = min(
        _MAX_ADVANCE_MINUTES, max(0, observed - target.margin_minutes)
    )
    for minute in range(1, advance + 1):
        if not _is_comparable(
            units, expected, target.at - minute * _MINUTE, target.timezone
        ):
            advance = minute - 1
            break
    return ShutdownAnalysis(
        "recommended" if advance else "no_advance",
        count,
        observed,
        advance,
        target.at - advance * _MINUTE if advance else None,
    )


async def for_model(
    sessions: Sessions,
    reader: AcSourceReader,
    model_id: uuid.UUID,
    query: ShutdownQuery,
) -> ShutdownAnalysis:
    """读取房间配置与历史观测并返回提前关机建议。

    Args: sessions, reader, model_id, query。
    """
    async with sessions.session() as session:
        model = await ac_model_crud.get(session, model_id)
        if model is None:
            raise ModelNotFound("模型不存在")
        require_shutdown(model.prediction_mode)
        configuration = await load_configuration(
            session,
            model.room_id,
            timezone=reader.timezone,
            rules=ExtractionRules(),
        )
    units = configuration.units
    if not units or len(units) != len(configuration.members):
        return ShutdownAnalysis("incomplete_sources")
    end = min(query.target_at, utcnow())
    window = TimeWindow(
        start=end - timedelta(days=query.lookback_days), end=end
    )
    frames = await read_shutdown_frames(reader, configuration, window)
    return _estimate(
        frames,
        [bound.unit for bound in units],
        _Target(
            query.target_at, reader.timezone, query.margin_minutes, query.serial
        ),
    )

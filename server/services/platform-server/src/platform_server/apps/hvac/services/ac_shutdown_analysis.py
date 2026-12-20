"""从 EMS 全停观测计算保守的提前关机建议。"""

import asyncio
import math
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

from platform_server.apps.hvac.errors import SourceUnavailable
from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    RoomUnit,
)
from platform_server.apps.hvac.schemas.ac_data import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_frames import (
    DECISION_METRICS,
    build_frames,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    Frame,
)

_MINUTE = timedelta(minutes=1)  # 单分钟时间间隔
_MIN_SAMPLES = 3  # 分析所需最少样本数
_SOURCE_BUDGET_S = 10  # 历史数据读取超时预算（秒）
_MAX_ADVANCE_MINUTES = 180  # 最大提前关机分钟数上限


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

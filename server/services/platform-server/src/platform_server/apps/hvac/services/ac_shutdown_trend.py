"""从同步的房间分钟帧计算关机前五分钟温湿度变化率。"""

import asyncio
import math
from collections.abc import Sequence
from datetime import datetime, timedelta

from lib.errors import AppError
from platform_server.apps.hvac.modeling.features import StartConditions
from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    RoomUnit,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_frames import (
    DECISION_METRICS,
    build_frames,
    is_plausible_celsius,
)
from platform_server.apps.hvac.services.ac_startup_rules import Frame

TREND_COLUMNS = ("room_temp_slope_5m", "room_humidity_slope_5m")
TREND_FRAME_COUNT = 6
_MINUTE = timedelta(minutes=1)
_WINDOW_MINUTES = TREND_FRAME_COUNT - 1
_METRICS = (METRIC_WORKSHOP_TEMP, METRIC_WORKSHOP_HUMIDITY)
_HUMIDITY_MAX = 100
_READ_TIMEOUT_S = 5.0


def _observed(frame: Frame, unit: RoomUnit) -> bool:
    readings = frame.readings.get(unit.serial, {})
    temperature, humidity = (readings.get(name) for name in _METRICS)
    frequency = readings.get(METRIC_FAN_FREQUENCY)
    return (
        temperature is not None
        and temperature != 0
        and is_plausible_celsius(temperature)
        and humidity is not None
        and 0 <= humidity <= _HUMIDITY_MAX
        and frequency is not None
        and math.isfinite(frequency)
        and frequency >= 0
    )


def shutdown_trend(
    frames: Sequence[Frame],
    units: Sequence[RoomUnit],
    group: frozenset[str],
    *,
    timezone: str = "Asia/Shanghai",
) -> tuple[float, float] | None:
    """返回连续五分钟全房平均温湿度的每分钟变化量。

    Args: frames, units, group。"""
    window = frames[-TREND_FRAME_COUNT:]
    if len(window) != TREND_FRAME_COUNT or not units or not group:
        return None
    first = window[0]
    if any(
        unit.at(first.ts, timezone) != unit.at(window[-1].ts, timezone)
        for unit in units
    ):
        return None
    for index, frame in enumerate(window):
        if not (
            frame.ts == first.ts + index * _MINUTE
            and frame.is_valid
            and frame.running == group
            and len(frame.readings) == len(units)
            and all(_observed(frame, unit) for unit in units)
        ):
            return None

    def slope(metric: str) -> float:
        deltas = (
            last - start
            for unit in units
            if (last := window[-1].readings[unit.serial].get(metric))
            is not None
            and (start := first.readings[unit.serial].get(metric)) is not None
        )
        return math.fsum(deltas) / (len(units) * _WINDOW_MINUTES)

    return slope(METRIC_WORKSHOP_TEMP), slope(METRIC_WORKSHOP_HUMIDITY)


async def read_live_trend(
    reader: AcSourceReader,
    config: RoomConfiguration,
    conditions: StartConditions,
    anchor: datetime,
) -> tuple[float, float] | None:
    """只读到首次同步采样时刻并复核两次读取的终帧。

    Args: reader, config, conditions, anchor。"""
    if any(
        bound.unit.at(anchor, config.timezone)
        != bound.unit.at(conditions.started_at, config.timezone)
        for bound in config.units
    ):
        return None
    window = TimeWindow(start=anchor - _WINDOW_MINUTES * _MINUTE, end=anchor)
    try:
        async with asyncio.timeout(_READ_TIMEOUT_S):
            rows = {
                bound.unit.serial: await reader.fetch_samples_through(
                    source_object=bound.source_object,
                    columns=DECISION_METRICS,
                    window=window,
                    row_limit=TREND_FRAME_COUNT + 1,
                )
                for bound in config.units
            }
    except (AppError, TimeoutError):
        return None
    if any(len(found) != TREND_FRAME_COUNT for found in rows.values()):
        return None
    units = [bound.unit for bound in config.units]
    frames = build_frames(units, rows, timezone=config.timezone)
    if len(frames) != TREND_FRAME_COUNT or frames[-1].ts != anchor:
        return None
    if any(
        frames[-1].readings.get(unit.serial, {}).get(metric)
        != conditions.readings.get(unit.serial, {}).get(metric)
        for unit in units
        for metric in _METRICS
    ):
        return None
    return shutdown_trend(
        frames,
        units,
        frozenset(conditions.running_set),
        timezone=config.timezone,
    )

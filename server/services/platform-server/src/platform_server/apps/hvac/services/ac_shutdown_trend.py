"""关机前五分钟温湿度变化率计算与实时趋势读取服务。"""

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
from platform_server.apps.hvac.services.ac_shutdown_conditions import (
    has_shutdown_readings,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_frames import (
    DECISION_METRICS,
    build_frames,
)
from platform_server.apps.hvac.services.ac_startup_rules import Frame

TREND_COLUMNS = ("room_temp_slope_5m", "room_humidity_slope_5m")  # 趋势特征列名
TREND_FRAME_COUNT = 6  # 趋势窗口帧数
_MINUTE = timedelta(minutes=1)  # 单分钟时间步长
_WINDOW_MINUTES = TREND_FRAME_COUNT - 1  # 趋势窗口跨度（分钟）
# 趋势计算的温湿度指标
_METRICS = (METRIC_WORKSHOP_TEMP, METRIC_WORKSHOP_HUMIDITY)
_READ_TIMEOUT_S = 5.0  # 实时趋势读取超时（秒）


def _observed(frame: Frame, unit: RoomUnit) -> bool:
    """判断指定机组在该帧是否具备完整有效观测。Args: frame, unit。"""
    readings = frame.readings.get(unit.serial, {})
    frequency = readings.get(METRIC_FAN_FREQUENCY)
    return (
        has_shutdown_readings(readings)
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
    """计算连续五分钟全房平均温湿度每分钟变化量。

    Args: frames, units, group, timezone。
    """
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
        """计算指定指标在窗口内的平均每分钟变化率。Args: metric。"""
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
    """读取锚点时刻前的实时趋势。Args: reader, config, conditions, anchor。"""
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
    if any(
        len(found) != TREND_FRAME_COUNT
        or len({row.ts for row in found}) != len(found)
        for found in rows.values()
    ):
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

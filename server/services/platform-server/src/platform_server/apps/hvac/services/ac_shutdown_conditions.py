"""停机试算和提前关机建议共用的房间实测工况。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Self

from platform_server.apps.hvac.modeling.features import (
    Readings,
    StartConditions,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
)
from platform_server.apps.hvac.schemas import LiveReadingsOut
from platform_server.apps.hvac.services.ac_startup_frames import (
    is_plausible_celsius,
)

_MAX_HUMIDITY = 100  # 湿度上限（百分比）


def has_shutdown_readings(values: Mapping[str, float | None]) -> bool:
    """验证停机观测所需的温湿度是否有效。Args: values。"""
    temperature = values.get(METRIC_WORKSHOP_TEMP)
    humidity = values.get(METRIC_WORKSHOP_HUMIDITY)
    return (
        temperature is not None
        and temperature != 0
        and is_plausible_celsius(temperature)
        and humidity is not None
        and 0 <= humidity <= _MAX_HUMIDITY
    )


@dataclass(frozen=True)
class ShutdownSnapshot:
    """同一采样时刻的运行组合与各机组实测读数。"""

    sampled_at: datetime
    running_set: tuple[str, ...]
    readings: Readings

    @classmethod
    def from_live(cls, live: LiveReadingsOut) -> Self | None:
        """从实时读数构建停机快照。Args: live。"""
        if not live.units:
            return None
        sampled_at = live.units[0].sampled_at
        earliest = live.as_of - timedelta(minutes=live.lookback_minutes)
        if sampled_at is None or not earliest <= sampled_at <= live.as_of:
            return None
        readings: dict[str, dict[str, float | None]] = {}
        running: list[str] = []
        for unit in live.units:
            values = unit.readings.model_dump()
            if (
                unit.sampled_at != sampled_at
                or unit.serial in readings
                or unit.is_running is None
                or not has_shutdown_readings(values)
            ):
                return None
            readings[unit.serial] = values
            if unit.is_running:
                running.append(unit.serial)
        if not running:
            return None
        return cls(sampled_at, tuple(sorted(running)), readings)

    def for_room(
        self, members: Sequence[str], *, at: datetime
    ) -> StartConditions | None:
        """当全房机组读数齐全时构造指定时刻的推理工况。Args: members, at。"""
        if set(self.readings) != set(members):
            return None
        return StartConditions(at, self.running_set, None, self.readings)

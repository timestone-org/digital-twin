"""提供开机事件到特征向量的统一构造能力。

特征口径见 docs/AC_MODEL_DESIGN.md §2.4。
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from functools import lru_cache
from zoneinfo import ZoneInfo

from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    RoomUnit,
)

FEATURE_VERSION = 4  # 特征口径版本号

_FRESH_TEMP = "fresh_air_temp"  # 新风温度测点键
_FRESH_HUMIDITY = "fresh_air_humidity"  # 新风湿度测点键
_CHILLED_TEMP = "chilled_water_supply_temp"  # 冷冻水供水温度测点键

PREDICTION_READING_METRICS = (  # 在线预测所需测点键
    METRIC_WORKSHOP_TEMP,
    METRIC_WORKSHOP_HUMIDITY,
    _FRESH_TEMP,
    _FRESH_HUMIDITY,
    _CHILLED_TEMP,
)

_RETURN_TEMP = "return_air_temp"  # 回风温度测点键
_RETURN_HUMIDITY = "return_air_humidity"  # 回风湿度测点键
_SUPPLY_TEMP = "supply_air_temp"  # 送风温度测点键
_SETPOINT_TEMP = "ac_temp_setpoint"  # 温度设定值测点键
_SETPOINT_HUMIDITY = "ac_humidity_setpoint"  # 湿度设定值测点键

_WORK_START_HOUR = 8  # 工作时段起始小时
_WORK_END_HOUR = 18  # 工作时段结束小时

Readings = Mapping[str, Mapping[str, float | None]]


@dataclass(frozen=True)
class StartConditions:
    """单次开机事件的起始工况条件。"""

    started_at: datetime
    running_set: tuple[str, ...]
    idle_minutes: int | None
    readings: Readings
    shutdown_trend: tuple[float, float] | None = None
    raw_readings: Readings | None = None
    minute_windows: Mapping[str, float] | None = None


@dataclass(frozen=True)
class EpisodeSample:
    """用于模型训练的单条事件样本。"""

    conditions: StartConditions
    duration_minutes: int


def prediction_conditions(
    conditions: StartConditions, *, should_keep_idle: bool
) -> StartConditions:
    """按在线预测可用范围裁剪历史起始条件。

    Args: conditions, should_keep_idle。
    """
    return replace(
        conditions,
        readings={
            serial: {
                metric: values[metric]
                for metric in PREDICTION_READING_METRICS
                if metric in values
            }
            for serial, values in conditions.readings.items()
        },
        idle_minutes=conditions.idle_minutes if should_keep_idle else None,
    )


def feature_names(units: Sequence[RoomUnit]) -> tuple[str, ...]:
    """返回指定机组集合对应的特征列名列表。

    Args: units。
    """
    return (
        "mean_temp",
        "mean_humidity",
        "worst_temp_over",
        "worst_humidity_over",
        "temp_margin",
        "humidity_margin",
        *(f"run_{unit.serial}" for unit in units),
        "running_count",
        "idle_minutes",
        "hour_sin",
        "hour_cos",
        "is_work_hours",
        "month_sin",
        "month_cos",
        "fresh_air_temp",
        "fresh_air_humidity",
        "chilled_water_temp",
        "setpoint_temp_gap",
        "setpoint_humidity_gap",
        "return_air_temp",
        "return_air_humidity",
        "supply_air_temp",
        "temp_spread",
        "humidity_spread",
        "workshop_enthalpy",
        "enthalpy_setpoint_gap",
        "fresh_return_temp_gap",
        "supply_return_temp_gap",
        *(f"winter_{unit.serial}" for unit in units),
    )


def build_row(
    conditions: StartConditions,
    *,
    units: Sequence[RoomUnit],
    timezone: str,
) -> list[float]:
    """构造单次开机起始条件的特征向量。

    Args: conditions, units, timezone。
    """
    units, seasons = _resolve_units(units, conditions.started_at, timezone)
    readings = conditions.readings
    running = frozenset(conditions.running_set)
    idle = conditions.idle_minutes
    return [
        _mean(_values(readings, units, METRIC_WORKSHOP_TEMP)),
        _mean(_values(readings, units, METRIC_WORKSHOP_HUMIDITY)),
        _worst_over(readings, units, METRIC_WORKSHOP_TEMP),
        _worst_over(readings, units, METRIC_WORKSHOP_HUMIDITY),
        _worst_margin(readings, units, METRIC_WORKSHOP_TEMP),
        _worst_margin(readings, units, METRIC_WORKSHOP_HUMIDITY),
        *(1.0 if unit.serial in running else 0.0 for unit in units),
        float(len(running)),
        float(idle) if idle is not None else math.nan,
        *_clock(conditions.started_at, timezone),
        _mean(_running_values(readings, running, _FRESH_TEMP)),
        _mean(_running_values(readings, running, _FRESH_HUMIDITY)),
        _mean(_running_values(readings, running, _CHILLED_TEMP)),
        _setpoint_gap(readings, units, METRIC_WORKSHOP_TEMP, _SETPOINT_TEMP),
        _setpoint_gap(
            readings, units, METRIC_WORKSHOP_HUMIDITY, _SETPOINT_HUMIDITY
        ),
        _mean(_running_values(readings, running, _RETURN_TEMP)),
        _mean(_running_values(readings, running, _RETURN_HUMIDITY)),
        _mean(_running_values(readings, running, _SUPPLY_TEMP)),
        _spread(_values(readings, units, METRIC_WORKSHOP_TEMP)),
        _spread(_values(readings, units, METRIC_WORKSHOP_HUMIDITY)),
        _mean(_enthalpies(readings, units)),
        _mean(_enthalpy_gaps(readings, units)),
        _mean(_pair_gaps(readings, running, _FRESH_TEMP, _RETURN_TEMP)),
        _mean(_pair_gaps(readings, running, _SUPPLY_TEMP, _RETURN_TEMP)),
        *seasons,
    ]


def instant_compliance(
    conditions: StartConditions, *, units: Sequence[RoomUnit], timezone: str
) -> float | None:
    """判定开机起始时刻房间是否已达标，信息不足时返回 None。

    Args: conditions, units, timezone。
    """
    if not units:
        return None
    has_missing = False
    has_limit = False
    for unit in units:
        values = conditions.readings.get(unit.serial, {})
        for metric, band in unit.at(
            conditions.started_at, timezone
        ).bands.items():
            if band.lower is None and band.upper is None:
                continue
            has_limit = True
            value = values.get(metric)
            if value is None or not math.isfinite(value):
                has_missing = True
            elif not band.contains(value):
                return 0.0
    return None if has_missing or not has_limit else 1.0


def _resolve_units(
    units: Sequence[RoomUnit], at: datetime, timezone: str
) -> tuple[list[RoomUnit], list[float]]:
    """一次性解析各机组的当季达标范围与冬季标识。

    Args: units, at, timezone。
    """
    resolved: list[RoomUnit] = []
    seasons: list[float] = []
    for unit in units:
        is_winter = unit.season_at(at, timezone) == "winter"
        seasons.append(1.0 if is_winter else 0.0)
        resolved.append(
            RoomUnit(
                serial=unit.serial,
                bands=unit.winter_bands if is_winter else unit.bands,
            )
        )
    return resolved, seasons


def build_matrix(
    samples: Sequence[EpisodeSample],
    *,
    units: Sequence[RoomUnit],
    timezone: str,
) -> list[list[float]]:
    """按输入顺序批量构造事件样本的特征矩阵。

    Args: samples, units, timezone。
    """
    return [
        build_row(sample.conditions, units=units, timezone=timezone)
        for sample in samples
    ]


def _values(
    readings: Readings, units: Sequence[RoomUnit], metric: str
) -> list[float]:
    """提取全部机组在指定指标上的有效读数。

    Args: readings, units, metric。
    """
    found = [readings.get(unit.serial, {}).get(metric) for unit in units]
    return [value for value in found if value is not None]


def _running_values(
    readings: Readings, running: frozenset[str], metric: str
) -> list[float]:
    """提取运行机组在指定指标上的有效读数。

    Args: readings, running, metric。
    """
    found = [readings.get(serial, {}).get(metric) for serial in running]
    return [value for value in found if value is not None]


def _mean(values: Sequence[float]) -> float:
    """计算数值序列的平均值，空序列返回缺失值。

    Args: values。
    """
    if not values:
        return math.nan
    return sum(values) / len(values)


def _edges(unit: RoomUnit, metric: str, value: float) -> list[float]:
    """计算机组某指标读数相对于达标边界的带符号偏差。

    Args: unit, metric, value。
    """
    band = unit.bands.get(metric)
    if band is None:
        return []
    found: list[float] = []
    if band.lower is not None:
        found.append(float(band.lower) - value)
    if band.upper is not None:
        found.append(value - float(band.upper))
    return found


def _worst_over(
    readings: Readings, units: Sequence[RoomUnit], metric: str
) -> float:
    """计算房间内最不利机组的指标超限量。

    Args: readings, units, metric。
    """
    found = [
        max([*edges, 0.0])
        for unit in units
        if (value := readings.get(unit.serial, {}).get(metric)) is not None
        and (edges := _edges(unit, metric, value))
    ]
    if not found:
        return math.nan
    return max(found)


def _worst_margin(
    readings: Readings, units: Sequence[RoomUnit], metric: str
) -> float:
    """计算房间级最不利机组的达标带余量。

    Args: readings, units, metric。
    """
    found = [
        max(edges)
        for unit in units
        if (value := readings.get(unit.serial, {}).get(metric)) is not None
        and (edges := _edges(unit, metric, value))
    ]
    if not found:
        return math.nan
    return max(found)


def _setpoint_gap(
    readings: Readings,
    units: Sequence[RoomUnit],
    metric: str,
    setpoint: str,
) -> float:
    """计算房间各机组当前读数相对设定值的平均偏差。

    Args: readings, units, metric, setpoint。
    """
    found: list[float] = []
    for unit in units:
        values = readings.get(unit.serial, {})
        current = values.get(metric)
        target = values.get(setpoint)
        if current is not None and target is not None:
            found.append(current - target)
    return _mean(found)


def _spread(values: Sequence[float]) -> float:
    """计算一组读数的极差。

    Args: values。
    """
    if not values:
        return math.nan
    return max(values) - min(values)


def _enthalpy(temp_c: float, humidity_pct: float) -> float:
    """根据温度与相对湿度计算湿空气比焓。

    Args: temp_c, humidity_pct。
    """
    if temp_c >= 0:
        saturation = 610.78 * math.exp(17.27 * temp_c / (temp_c + 237.3))
    else:
        saturation = 610.78 * math.exp(21.88 * temp_c / (temp_c + 265.5))
    vapor = humidity_pct / 100.0 * saturation
    pressure = 101325.0
    dry = max(pressure - vapor, 0.01 * pressure)
    ratio = 0.622 * vapor / dry
    return 1.006 * temp_c + ratio * (2501.0 + 1.86 * temp_c)


def _enthalpies(readings: Readings, units: Sequence[RoomUnit]) -> list[float]:
    """计算各机组车间空气的比焓。

    Args: readings, units。
    """
    found: list[float] = []
    for unit in units:
        values = readings.get(unit.serial, {})
        temperature = values.get(METRIC_WORKSHOP_TEMP)
        humidity = values.get(METRIC_WORKSHOP_HUMIDITY)
        if temperature is not None and humidity is not None:
            found.append(_enthalpy(temperature, humidity))
    return found


def _enthalpy_gaps(
    readings: Readings, units: Sequence[RoomUnit]
) -> list[float]:
    """计算各机组当前空气比焓与设定比焓之差。

    Args: readings, units。
    """
    found: list[float] = []
    for unit in units:
        values = readings.get(unit.serial, {})
        temperature = values.get(METRIC_WORKSHOP_TEMP)
        humidity = values.get(METRIC_WORKSHOP_HUMIDITY)
        target_temperature = values.get(_SETPOINT_TEMP)
        target_humidity = values.get(_SETPOINT_HUMIDITY)
        if temperature is None or humidity is None:
            continue
        if target_temperature is None or target_humidity is None:
            continue
        found.append(
            _enthalpy(temperature, humidity)
            - _enthalpy(target_temperature, target_humidity)
        )
    return found


def _pair_gaps(
    readings: Readings,
    running: frozenset[str],
    first: str,
    second: str,
) -> list[float]:
    """计算运行机组上两个指定测点读数的差值。

    Args: readings, running, first, second。
    """
    found: list[float] = []
    for serial in running:
        values = readings.get(serial, {})
        left = values.get(first)
        right = values.get(second)
        if left is not None and right is not None:
            found.append(left - right)
    return found


@lru_cache(maxsize=32)
def _zone_of(timezone: str) -> ZoneInfo:
    """按时区标识缓存并解析对应的时区对象。

    Args: timezone。
    """
    return ZoneInfo(timezone)


def _clock(started_at: datetime, timezone: str) -> list[float]:
    """根据当地时区生成起始时刻的周期时间与工作时段特征。

    Args: started_at, timezone。
    """
    local = started_at.astimezone(_zone_of(timezone))
    hour = local.hour + local.minute / 60
    month_turn = (local.month - 1) / 12
    return [
        math.sin(2 * math.pi * hour / 24),
        math.cos(2 * math.pi * hour / 24),
        1.0 if _WORK_START_HOUR <= local.hour < _WORK_END_HOUR else 0.0,
        math.sin(2 * math.pi * month_turn),
        math.cos(2 * math.pi * month_turn),
    ]

"""构建工作流推理所需的房间特征映射。"""

import math
from collections.abc import Sequence

from platform_server.apps.hvac.datasets import (
    OUTDOOR_METRICS,
    RAW_MINUTE_METRICS,
    MetricSpec,
)
from platform_server.apps.hvac.modeling.features import (
    StartConditions,
    build_row,
    feature_names,
    instant_compliance,
    prediction_conditions,
)
from platform_server.apps.hvac.rooms import RoomUnit
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_shutdown_trend import TREND_COLUMNS
from platform_server.apps.hvac.services.ac_startup_windows import WINDOW_COLUMNS


def startup_raw_columns(
    units: Sequence[RoomUnit],
) -> dict[str, tuple[str, MetricSpec]]:
    """按机组和测点目录建立开机原始列。Args: units。"""
    return {
        f"raw_{unit.serial}_{metric.key}": (unit.serial, metric)
        for unit in units
        for metric in RAW_MINUTE_METRICS
    }


def raw_value(
    conditions: StartConditions, serial: str, metric: MetricSpec
) -> float | None:
    """读取指定机组的有限原值。Args: conditions, serial, metric。"""
    readings = (
        conditions.raw_readings
        if conditions.raw_readings is not None
        else conditions.readings
    )
    value = readings.get(serial, {}).get(metric.key)
    return value if value is not None and math.isfinite(value) else None


def outdoor_value(
    conditions: StartConditions, metric: MetricSpec
) -> float | None:
    """同站测点在多个机组视图重复，仅取一份。Args: conditions, metric。"""
    readings = (
        conditions.raw_readings
        if conditions.raw_readings is not None
        else conditions.readings
    )
    for serial in sorted(readings):
        value = raw_value(conditions, serial, metric)
        if value is not None:
            return value
    return None


def workflow_features(
    configuration: RoomConfiguration,
    conditions: StartConditions,
    columns: tuple[str, ...],
    *,
    is_complete_startup: bool = False,
) -> dict[str, float]:
    """按目标列集合构建单次推理的特征映射。

    Args: configuration, conditions, columns, is_complete_startup。
    """
    units = sorted(
        (unit.unit for unit in configuration.units),
        key=lambda unit: unit.serial,
    )
    values = build_row(
        (
            conditions
            if is_complete_startup
            else prediction_conditions(
                conditions,
                should_keep_idle="instant_compliance" in columns,
            )
        ),
        units=units,
        timezone=configuration.timezone,
    )
    by_name = dict(zip(feature_names(units), values, strict=True))
    for metric in OUTDOOR_METRICS:
        value = outdoor_value(conditions, metric)
        by_name[metric.key] = math.nan if value is None else value
    if any(name.startswith("raw_") for name in columns):
        for key, (serial, metric) in startup_raw_columns(units).items():
            raw = raw_value(conditions, serial, metric)
            by_name[key] = math.nan if raw is None else raw
    if "instant_compliance" in columns:
        fact = instant_compliance(
            conditions, units=units, timezone=configuration.timezone
        )
        by_name["instant_compliance"] = float("nan") if fact is None else fact
    if any(key in WINDOW_COLUMNS for key in columns):
        for key in WINDOW_COLUMNS:
            by_name[key] = (conditions.minute_windows or {}).get(key, math.nan)
    if conditions.shutdown_trend is not None:
        by_name.update(
            zip(TREND_COLUMNS, conditions.shutdown_trend, strict=True)
        )
    return by_name

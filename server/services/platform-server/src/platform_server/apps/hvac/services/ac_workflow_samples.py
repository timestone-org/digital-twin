"""分析工作流使用的空调数据公开面。"""

from collections.abc import Sequence
from dataclasses import replace
from datetime import datetime

from platform_server.apps.hvac.catalog import AC_VIEW
from platform_server.apps.hvac.datasets import (
    OUTDOOR_METRICS,
    RAW_MINUTE_METRIC_KEYS,
    MetricSpec,
)
from platform_server.apps.hvac.modeling.curation import curate
from platform_server.apps.hvac.modeling.features import (
    FEATURE_VERSION,
    PREDICTION_READING_METRICS,
    EpisodeSample,
    StartConditions,
    build_row,
    feature_names,
    instant_compliance,
    prediction_conditions,
)
from platform_server.apps.hvac.rooms import RoomUnit
from platform_server.apps.hvac.schemas.ac_data import TimeWindow
from platform_server.apps.hvac.services.ac_live_readings import (
    observation_columns_many,
    original_values,
    raw_readings,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader

__all__ = [
    "AC_VIEW",
    "FEATURE_VERSION",
    "OUTDOOR_METRICS",
    "PREDICTION_READING_METRICS",
    "EpisodeSample",
    "MetricSpec",
    "RoomUnit",
    "StartConditions",
    "TimeWindow",
    "build_row",
    "curate",
    "feature_names",
    "instant_compliance",
    "load_prestart_samples",
    "prediction_conditions",
]


async def load_prestart_samples[T](
    reader: AcSourceReader,
    configuration: RoomConfiguration,
    samples: Sequence[tuple[StartConditions, T]],
) -> list[tuple[StartConditions, T]]:
    """按事件时刻关联逐机开机前的测点。Args: reader, configuration, samples。"""
    moments = [conditions.started_at for conditions, _ in samples]
    readings: dict[datetime, dict[str, dict[str, float | None]]] = {
        at: {} for at in moments
    }
    raw: dict[datetime, dict[str, dict[str, float | None]]] = {
        at: {} for at in moments
    }
    columns_by_object = await observation_columns_many(
        reader, [bound.source_object for bound in configuration.units]
    )
    for bound in configuration.units:
        columns = columns_by_object.get(
            bound.source_object.lower(), RAW_MINUTE_METRIC_KEYS
        )
        rows = await reader.before_startups(
            bound.source_object, moments, columns
        )
        for at, row in rows.items():
            readings[at][bound.unit.serial] = raw_readings(row)
            raw[at][bound.unit.serial] = original_values(row)
    return [
        (
            replace(
                conditions,
                readings=readings[conditions.started_at],
                raw_readings=raw[conditions.started_at],
            ),
            minutes,
        )
        for conditions, minutes in samples
    ]

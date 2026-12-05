"""房间全停到首次失标的试算与实时发布。"""

import math
import uuid
from dataclasses import replace
from datetime import datetime, timedelta
from statistics import median

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import ac_model_crud
from platform_server.apps.hvac.errors import ModelConfigInvalid, ModelNotFound
from platform_server.apps.hvac.modeling.features import (
    Readings,
    StartConditions,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
)
from platform_server.apps.hvac.schemas import LiveReadingsOut, TimeWindow
from platform_server.apps.hvac.schemas.ac_model_maintenance import (
    ShutdownLossPredictIn,
    ShutdownLossPredictOut,
)
from platform_server.apps.hvac.services.ac_live_readings import fetch_live
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_shutdown_analysis import (
    observe_shutdowns,
    read_shutdown_frames,
)
from platform_server.apps.hvac.services.ac_shutdown_trend import read_live_trend
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_frames import (
    is_plausible_celsius,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
    load_targets,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startup_assessment import has_limits

_MAX_HUMIDITY = 100
_MIN_COMPLETE = 3
_MAX_LOSS_MINUTES = 14 * 24 * 60


def _live_conditions(live: LiveReadingsOut) -> StartConditions | None:
    """确认所有机组的读数来自同一观测时刻。

    Args: live。"""
    moments = {unit.sampled_at for unit in live.units}
    if len(moments) != 1 or any(unit.is_running is None for unit in live.units):
        return None
    sampled_at = moments.pop()
    if sampled_at is None or not (
        live.as_of - timedelta(minutes=live.lookback_minutes)
        <= sampled_at
        <= live.as_of
    ):
        return None
    group = tuple(sorted(unit.serial for unit in live.units if unit.is_running))
    if not group:
        return None
    return StartConditions(
        started_at=live.as_of,
        running_set=group,
        idle_minutes=None,
        readings={
            unit.serial: unit.readings.model_dump() for unit in live.units
        },
    )


def _measured(readings: Readings, serial: str) -> bool:
    """核对全停标签使用的两项环境读数。

    Args: readings, serial。"""
    values = readings.get(serial, {})
    temperature, humidity = values.get(METRIC_WORKSHOP_TEMP), values.get(
        METRIC_WORKSHOP_HUMIDITY
    )
    return (
        temperature is not None
        and temperature != 0
        and is_plausible_celsius(temperature)
        and humidity is not None
        and 0 <= humidity <= _MAX_HUMIDITY
    )


def _predicted(
    at: datetime,
    minutes: float,
    *,
    count: int = 0,
    version_id: uuid.UUID | None = None,
) -> ShutdownLossPredictOut:
    return ShutdownLossPredictOut(
        status="predicted",
        shutdown_at=at,
        sample_count=count,
        predicted_loss_minutes=minutes,
        predicted_loss_at=at + timedelta(minutes=minutes),
        workflow_model_version_id=version_id,
    )


def _configuration_issue(
    config: RoomConfiguration, at: datetime
) -> ShutdownLossPredictOut | None:
    """核对同房绑定和有效范围。

    Args: config, at。"""
    if not config.units or len(config.units) != len(config.members):
        return ShutdownLossPredictOut(
            status="incomplete_sources", shutdown_at=at
        )
    if not any(
        has_limits(bound.unit.at(at, config.timezone).bands)
        for bound in config.units
    ):
        return ShutdownLossPredictOut(status="no_compliance", shutdown_at=at)
    return None


async def _estimate(
    targets: WorkflowTargets,
    conditions: StartConditions,
    inference: WorkflowInference,
) -> ShutdownLossPredictOut | None:
    """核对同房间起始状态并使用同目标的冻结版本。

    Args: targets, conditions, inference。"""
    config, at = targets.configuration, conditions.started_at
    units = [bound.unit.at(at, config.timezone) for bound in config.units]
    if not all(_measured(conditions.readings, unit.serial) for unit in units):
        return ShutdownLossPredictOut(status="missing_readings", shutdown_at=at)
    if not all(
        unit.is_in_band(conditions.readings[unit.serial]) for unit in units
    ):
        return _predicted(at, 0)
    target = targets.for_group(
        "hvac_shutdown_loss", list(conditions.running_set)
    )
    if (
        targets.needs_loss_trend(conditions.running_set)
        and conditions.shutdown_trend is None
    ):
        return None
    if target is not None:
        value = await inference.estimate(target, config, conditions)
        if (
            value is not None
            and math.isfinite(value)
            and 0 <= value <= _MAX_LOSS_MINUTES
        ):
            return _predicted(at, value, version_id=target.id)
    return None


async def _with_live_trend(
    reader: AcSourceReader,
    targets: WorkflowTargets,
    live: LiveReadingsOut,
    conditions: StartConditions,
) -> StartConditions:
    """需要时读取训练同口径的五分钟趋势。

    Args: reader, targets, live, conditions。"""
    anchor = live.units[0].sampled_at
    if (
        anchor is None
        or conditions.started_at - anchor > timedelta(minutes=1)
        or not targets.needs_loss_trend(conditions.running_set)
    ):
        return conditions
    trend = await read_live_trend(
        reader, targets.configuration, conditions, anchor
    )
    return replace(conditions, shutdown_trend=trend)


async def predict_live(
    sessions: Sessions,
    model_id: uuid.UUID,
    live: LiveReadingsOut,
    *,
    reader: AcSourceReader,
    inference: WorkflowInference | None,
) -> float | None:
    """只用发布器已取得的同步实测和绑定版本。

    Args: sessions, model_id, live, reader, inference。"""
    conditions = _live_conditions(live)
    if conditions is None or inference is None:
        return None
    async with sessions.session() as session:
        targets = await load_targets(session, model_id, reader.timezone)
    if targets is None or set(conditions.readings) != set(
        targets.configuration.members
    ):
        return None
    if (
        targets.for_group("hvac_shutdown_loss", list(conditions.running_set))
        is None
    ):
        return None
    if _configuration_issue(targets.configuration, conditions.started_at):
        return None
    conditions = await _with_live_trend(reader, targets, live, conditions)
    result = await _estimate(targets, conditions, inference)
    return result.predicted_loss_minutes if result else None


async def _manual_targets(
    sessions: Sessions, model_id: uuid.UUID, timezone: str
) -> WorkflowTargets:
    async with sessions.session() as session:
        targets = await load_targets(session, model_id, timezone)
        if targets is not None:
            return targets
        model = await ac_model_crud.get(session, model_id)
        if model is None:
            raise ModelNotFound("模型不存在")
        config = await load_configuration(
            session, model.room_id, timezone=timezone, rules=ExtractionRules()
        )
    return WorkflowTargets(config, {})


async def _historical(
    reader: AcSourceReader,
    targets: WorkflowTargets,
    conditions: StartConditions,
    window: TimeWindow,
) -> ShutdownLossPredictOut:
    """同范围同组合已观测失标样本的中位数。

    Args: reader, targets, conditions, window。"""
    config, at = targets.configuration, conditions.started_at
    units = [bound.unit for bound in config.units]
    frames = await read_shutdown_frames(reader, config, window)
    rows = observe_shutdowns(
        frames,
        units,
        timezone=config.timezone,
        expected=[unit.at(at, config.timezone) for unit in units],
    )
    group = frozenset(conditions.running_set)
    values = [
        row.loss_minutes
        for row in rows
        if row.preceding.running == group and row.loss_minutes is not None
    ]
    if len(values) < _MIN_COMPLETE:
        return ShutdownLossPredictOut(
            status="insufficient_samples",
            shutdown_at=at,
            sample_count=len(values),
        )
    return _predicted(at, median(values), count=len(values))


async def _conditions_for_trial(
    reader: AcSourceReader,
    targets: WorkflowTargets,
    payload: ShutdownLossPredictIn,
    end: datetime,
) -> StartConditions | None:
    """读取指定时刻之前的实际工况，或采用单帧假设。

    Args: reader, targets, payload, end。"""
    group = tuple(payload.running_set)
    at = payload.at or end
    if at > end and payload.readings is None:
        return None
    if payload.readings is not None:
        readings = {
            serial: value.model_dump()
            for serial, value in payload.readings.items()
        }
        return StartConditions(at, group, None, readings)
    live = await fetch_live(reader, targets.configuration.units, at=end)
    conditions = _live_conditions(live)
    if conditions is None or conditions.running_set != group:
        return None
    return await _with_live_trend(
        reader, targets, live, replace(conditions, started_at=at)
    )


async def predict(
    sessions: Sessions,
    reader: AcSourceReader,
    model_id: uuid.UUID,
    payload: ShutdownLossPredictIn,
    inference: WorkflowInference,
) -> ShutdownLossPredictOut:
    """使用给定工况或关机时刻前的实测估计首次越界。

    Args: sessions, reader, model_id, payload, inference。"""
    targets = await _manual_targets(sessions, model_id, reader.timezone)
    config = targets.configuration
    now = utcnow()
    at = payload.at or now
    end = min(at, now)
    group = tuple(payload.running_set)
    if not set(group).issubset(config.members) or not set(
        payload.readings or {}
    ).issubset(config.members):
        raise ModelConfigInvalid("运行组合和读数必须属于这个房间")
    issue = _configuration_issue(config, at)
    if issue:
        return issue
    conditions = await _conditions_for_trial(reader, targets, payload, end)
    if conditions is None:
        return ShutdownLossPredictOut(status="missing_readings", shutdown_at=at)
    found = await _estimate(targets, conditions, inference)
    if found is not None:
        return found
    window = TimeWindow(
        start=end - timedelta(days=payload.lookback_days), end=end
    )
    historical = await _historical(reader, targets, conditions, window)
    historical.is_trend_unavailable = (
        targets.needs_loss_trend(group) and conditions.shutdown_trend is None
    )
    return historical

"""房间全停到首次失标的试算与实时发布。"""

import math
import uuid
from dataclasses import replace
from datetime import datetime, timedelta
from statistics import median

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.errors import ModelConfigInvalid
from platform_server.apps.hvac.modeling.features import StartConditions
from platform_server.apps.hvac.schemas import LiveReadingsOut, TimeWindow
from platform_server.apps.hvac.schemas.ac_model_maintenance import (
    ShutdownLossPredictIn,
    ShutdownLossPredictOut,
)
from platform_server.apps.hvac.services.ac_live_readings import fetch_live
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_shutdown_analysis import (
    observe_shutdowns,
    read_shutdown_frames,
)
from platform_server.apps.hvac.services.ac_shutdown_conditions import (
    ShutdownSnapshot,
    has_shutdown_readings,
)
from platform_server.apps.hvac.services.ac_shutdown_trend import read_live_trend
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
    load_targets,
    shutdown_trial_targets,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startup_assessment import has_limits

_MIN_COMPLETE = 3
_MAX_LOSS_MINUTES = 14 * 24 * 60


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
    sampled_at: datetime,
    conditions: StartConditions,
) -> StartConditions:
    """需要时读取训练同口径的五分钟趋势。

    Args: reader, targets, sampled_at, conditions。"""
    age = conditions.started_at - sampled_at
    if age > timedelta(minutes=1) or not targets.needs_loss_trend(
        conditions.running_set
    ):
        return conditions
    trend = await read_live_trend(
        reader, targets.configuration, conditions, sampled_at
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
    snapshot = ShutdownSnapshot.from_live(live)
    if snapshot is None or inference is None:
        return None
    async with sessions.session() as session:
        targets = await load_targets(session, model_id, reader.timezone)
    if targets is None:
        return None
    conditions = snapshot.for_room(targets.configuration.members, at=live.as_of)
    if conditions is None:
        return None
    if (
        targets.for_group("hvac_shutdown_loss", list(conditions.running_set))
        is None
    ):
        return None
    if _configuration_issue(targets.configuration, conditions.started_at):
        return None
    conditions = await _with_live_trend(
        reader, targets, snapshot.sampled_at, conditions
    )
    result = await _estimate(targets, conditions, inference)
    return result.predicted_loss_minutes if result else None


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
        if not all(
            has_shutdown_readings(readings.get(serial, {}))
            for serial in targets.configuration.members
        ):
            return None
        return StartConditions(at, group, None, readings)
    live = await fetch_live(reader, targets.configuration.units, at=end)
    snapshot = ShutdownSnapshot.from_live(live)
    if snapshot is None or snapshot.running_set != group:
        return None
    conditions = snapshot.for_room(targets.configuration.members, at=at)
    if conditions is None:
        return None
    return await _with_live_trend(
        reader, targets, snapshot.sampled_at, conditions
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
    async with sessions.session() as session:
        targets = await shutdown_trial_targets(
            session, model_id, reader.timezone
        )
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

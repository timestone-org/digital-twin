"""房间全停到首次失标的停机试算与实时预测服务。"""

import math
import uuid
from dataclasses import replace
from datetime import datetime, timedelta

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.errors import ModelConfigInvalid
from platform_server.apps.hvac.modeling.features import (
    StartConditions,
    instant_compliance,
)
from platform_server.apps.hvac.schemas import LiveReadingsOut
from platform_server.apps.hvac.schemas.ac_model_maintenance import (
    ShutdownLossPredictIn,
    ShutdownLossPredictOut,
)
from platform_server.apps.hvac.services.ac_live_readings import fetch_live
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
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
from platform_server.apps.modeling.services.jsonshape import as_dict
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)

_MAX_LOSS_MINUTES = 14 * 24 * 60  # 失标预测时长上限（分钟）


def _needs_trend(target: FrozenRegression) -> bool:
    """判断冻结失标版本是否需要五分钟趋势输入。Args: target。"""
    return (
        as_dict(target.serving.get("hvac_source")).get("input_mode")
        == "trend_5m"
    )


def _predicted(
    at: datetime,
    minutes: float,
    *,
    count: int = 0,
    version_id: uuid.UUID | None = None,
) -> ShutdownLossPredictOut:
    """构造已预测状态的停机失标输出。Args: at, minutes, count, version_id。"""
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
    """校验房间机组绑定与合规范围配置。Args: config, at。"""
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
    config: RoomConfiguration,
    target: FrozenRegression | None,
    conditions: StartConditions,
    inference: WorkflowInference,
    *,
    is_trend_needed: bool,
) -> ShutdownLossPredictOut | None:
    """基于目标模型与起始工况估计失标时长。

    Args: config, target, conditions, inference, is_trend_needed。
    """
    if target is None:
        return None
    at = conditions.started_at
    fact = instant_compliance(
        conditions,
        units=[bound.unit for bound in config.units],
        timezone=config.timezone,
    )
    if fact == 0:
        return _predicted(at, 0, version_id=target.id)
    if is_trend_needed and conditions.shutdown_trend is None:
        return None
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
    config: RoomConfiguration,
    sampled_at: datetime,
    conditions: StartConditions,
    *,
    is_trend_needed: bool,
) -> StartConditions:
    """按需为推理工况补充关机前变化趋势。

    Args: reader, config, sampled_at, conditions, is_trend_needed。
    """
    age = conditions.started_at - sampled_at
    if age > timedelta(minutes=1) or not is_trend_needed:
        return conditions
    trend = await read_live_trend(reader, config, conditions, sampled_at)
    return replace(conditions, shutdown_trend=trend)


async def predict_live(
    sessions: Sessions,
    model_id: uuid.UUID,
    live: LiveReadingsOut,
    *,
    reader: AcSourceReader,
    inference: WorkflowInference | None,
    targets: WorkflowTargets | None = None,
) -> float | None:
    """基于同步实测读数预测当前停机失标时长。

    Args: sessions, model_id, live, reader, inference, targets。
    """
    snapshot = ShutdownSnapshot.from_live(live)
    if snapshot is None or inference is None:
        return None
    resolved = targets
    if resolved is None:
        async with sessions.session() as session:
            resolved = await load_targets(session, model_id, reader.timezone)
    if resolved is None:
        return None
    conditions = snapshot.for_room(
        resolved.configuration.members, at=live.as_of
    )
    if conditions is None:
        return None
    target = resolved.for_group(
        "hvac_shutdown_loss", list(conditions.running_set)
    )
    if target is None:
        return None
    if _configuration_issue(resolved.configuration, conditions.started_at):
        return None
    is_trend_needed = _needs_trend(target)
    conditions = await _with_live_trend(
        reader,
        resolved.configuration,
        snapshot.sampled_at,
        conditions,
        is_trend_needed=is_trend_needed,
    )
    result = await _estimate(
        resolved.configuration,
        target,
        conditions,
        inference,
        is_trend_needed=is_trend_needed,
    )
    return result.predicted_loss_minutes if result else None


async def _conditions_for_trial(
    reader: AcSourceReader,
    config: RoomConfiguration,
    payload: ShutdownLossPredictIn,
    end: datetime,
) -> tuple[StartConditions, datetime | None] | None:
    """构造试算所需的起始工况及可选实测采样时刻。

    Args: reader, config, payload, end。
    """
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
            for serial in config.members
        ):
            return None
        return StartConditions(at, group, None, readings), None
    live = await fetch_live(reader, config.units, at=end)
    snapshot = ShutdownSnapshot.from_live(live)
    if snapshot is None or snapshot.running_set != group:
        return None
    conditions = snapshot.for_room(config.members, at=at)
    if conditions is None:
        return None
    return conditions, snapshot.sampled_at


async def predict(
    sessions: Sessions,
    reader: AcSourceReader,
    model_id: uuid.UUID,
    payload: ShutdownLossPredictIn,
    inference: WorkflowInference,
) -> ShutdownLossPredictOut:
    """执行房间停机失标时长试算。

    Args: sessions, reader, model_id, payload, inference。
    """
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
    trial = await _conditions_for_trial(reader, config, payload, end)
    if trial is None:
        return ShutdownLossPredictOut(status="missing_readings", shutdown_at=at)
    conditions, sampled_at = trial
    target = targets.for_group("hvac_shutdown_loss", list(group))
    is_trend_needed = target is not None and _needs_trend(target)
    if sampled_at is not None:
        conditions = await _with_live_trend(
            reader,
            config,
            sampled_at,
            conditions,
            is_trend_needed=is_trend_needed,
        )
    found = await _estimate(
        config,
        target,
        conditions,
        inference,
        is_trend_needed=is_trend_needed,
    )
    if found is not None:
        return found
    return ShutdownLossPredictOut(
        status="workflow_unavailable",
        shutdown_at=at,
        is_trend_unavailable=is_trend_needed
        and conditions.shutdown_trend is None,
    )

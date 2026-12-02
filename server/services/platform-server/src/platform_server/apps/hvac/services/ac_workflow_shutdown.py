"""停机工作流只在历史观测支持的范围内调整提前量。"""

import math
import uuid
from dataclasses import replace
from datetime import timedelta

from lib.errors import AppError
from platform_server.apps.hvac.modeling.features import StartConditions
from platform_server.apps.hvac.services.ac_live_readings import fetch_live
from platform_server.apps.hvac.services.ac_shutdown_analysis import (
    ShutdownAnalysis,
    ShutdownQuery,
    for_model,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
    load_targets,
)
from platform_server.apps.hvac.services.sessions import Sessions


async def analyze(
    sessions: Sessions,
    reader: AcSourceReader,
    model_id: uuid.UUID,
    query: ShutdownQuery,
    inference: WorkflowInference,
) -> ShutdownAnalysis:
    """取出分析版本并在历史经验建议内采用其停机后达标估计。"""
    baseline = await for_model(sessions, reader, model_id, query)
    if baseline.status != "recommended" or baseline.advance_minutes is None:
        return baseline
    async with sessions.session() as session:
        targets = await load_targets(session, model_id, reader.timezone)
    if targets is None or not any(
        kind == "hvac_shutdown" for kind, _ in targets.targets
    ):
        return baseline
    estimate = await _live_estimate(
        reader, targets, query, baseline.advance_minutes, inference
    )
    if estimate is None or estimate[0] < 0:
        return baseline
    value, version_id = estimate
    advance = min(
        baseline.advance_minutes,
        max(0, math.floor(value) - query.margin_minutes),
    )
    return replace(
        baseline,
        status="recommended" if advance else "no_advance",
        advance_minutes=advance,
        workflow_model_version_id=version_id,
        recommended_shutdown_at=(
            query.target_at - timedelta(minutes=advance) if advance else None
        ),
    )


async def _live_estimate(
    reader: AcSourceReader,
    targets: WorkflowTargets,
    query: ShutdownQuery,
    advance_minutes: int,
    inference: WorkflowInference,
) -> tuple[float, uuid.UUID] | None:
    """用能够确认的运行组合与实测读数计算停机后的保持时间。"""
    try:
        live = await fetch_live(reader, targets.configuration.units)
    except AppError:
        return None
    if any(unit.is_running is None for unit in live.units):
        return None
    running = sorted(unit.serial for unit in live.units if unit.is_running)
    if not running or (query.serial is not None and running != [query.serial]):
        return None
    target = targets.for_group("hvac_shutdown", running)
    if target is None:
        return None
    value = await inference.estimate(
        target,
        targets.configuration,
        StartConditions(
            started_at=query.target_at - timedelta(minutes=advance_minutes),
            running_set=tuple(running),
            idle_minutes=None,
            readings={
                unit.serial: unit.readings.model_dump() for unit in live.units
            },
        ),
    )
    return (value, target.id) if value is not None else None

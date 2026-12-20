"""提供结合历史基线与当前推理结果的提前关机分析能力。"""

import math
import uuid
from dataclasses import replace
from datetime import timedelta

from integration.legacy_hvac.shutdown_analysis import (
    ShutdownAnalysis,
    ShutdownQuery,
    for_model,
)
from lib.errors import AppError
from platform_server.apps.hvac.services.ac_live_readings import fetch_live
from platform_server.apps.hvac.services.ac_shutdown_conditions import (
    ShutdownSnapshot,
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
    """结合历史建议与停机工作流推理结果返回最终提前关机建议。

    Args: sessions, reader, model_id, query, inference。
    """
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
    """根据当前可确认的运行组合与读数估算停机后的保持时长。

    Args: reader, targets, query, advance_minutes, inference。
    """
    try:
        live = await fetch_live(reader, targets.configuration.units)
    except AppError:
        return None
    snapshot = ShutdownSnapshot.from_live(live)
    if snapshot is None:
        return None
    conditions = snapshot.for_room(
        targets.configuration.members,
        at=query.target_at - timedelta(minutes=advance_minutes),
    )
    if conditions is None or (
        query.serial is not None and conditions.running_set != (query.serial,)
    ):
        return None
    target = targets.for_group("hvac_shutdown", list(conditions.running_set))
    if target is None:
        return None
    value = await inference.estimate(target, targets.configuration, conditions)
    return (value, target.id) if value is not None else None

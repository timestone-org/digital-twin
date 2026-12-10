"""开机批次原始事件与审计事实；此层不筛行。"""

import json
import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    ac_startup_episode_crud,
    ac_startup_exclusion_crud,
)
from platform_server.apps.hvac.modeling.features import (
    StartConditions,
    instant_compliance,
)
from platform_server.apps.hvac.models import AcStartupBatch, AcStartupEpisode
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    legacy_startup_assessment,
    load_configuration,
    read_batch_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_training_inputs import (
    resolve_training_batch,
)
from platform_server.apps.hvac.startup_assessment import cold_start_assessment


@dataclass(frozen=True)
class EventFacts:
    event_id: str
    batch_id: str
    room_id: str
    started_at: str
    complied_at: str | None
    running_set: str
    outcome: str
    is_excluded: bool
    exclusion_reason: str | None
    is_assessed: bool
    is_label_consistent: bool
    event_readings: str
    created_at: str
    updated_at: str


@dataclass(frozen=True)
class EventBatch:
    batch: AcStartupBatch
    configuration: RoomConfiguration
    observations: list[tuple[StartConditions, float | None]]
    facts: dict[datetime, EventFacts]


def _start(row: AcStartupEpisode) -> StartConditions:
    return StartConditions(
        row.started_at, tuple(row.running_set), row.idle_minutes, row.readings
    )


async def read_event_batch(
    session: AsyncSession,
    room: uuid.UUID,
    batch_id: uuid.UUID | None,
    timezone: str,
) -> EventBatch:
    """读取全批事件。Args: session, room, batch_id, timezone。"""
    batch = await resolve_training_batch(session, room, batch_id)
    config = await load_configuration(
        session, room, timezone=timezone, rules=ExtractionRules()
    )
    rows = await ac_startup_episode_crud.list_by_batch(session, batch.id)
    exclusions = await ac_startup_exclusion_crud.map_by_room(session, room)
    assessment = legacy_startup_assessment(
        batch, read_batch_configuration(batch)
    )
    units = [unit.unit for unit in config.units]
    scope = {unit.serial for unit in units}
    configured = cold_start_assessment(units, timezone)
    current = batch_id is not None or (
        batch.configuration_snapshot is not None
        and batch.params_fingerprint == config.fingerprint()
    )
    obs: list[tuple[StartConditions, float | None]] = []
    facts: dict[datetime, EventFacts] = {}
    for row in rows:
        start = _start(row)
        duration = row.duration_minutes
        obs.append((start, duration))
        exclusion = exclusions.get(row.started_at)
        fact = instant_compliance(start, units=units, timezone=timezone)
        consistent = duration is not None and not (fact == 1 and duration != 0)
        if batch_id and configured.allows(row.started_at) and fact is not None:
            consistent = consistent and (fact == 1) == (duration == 0)
        assessed = (
            assessment is None or assessment.allows(row.started_at)
        ) and current
        if batch_id:
            assessed = (
                assessed
                and bool(row.running_set)
                and set(row.running_set) <= scope
            )
        facts[row.started_at] = _facts(
            row, exclusion.reason if exclusion else None, assessed, consistent
        )
    return EventBatch(batch, config, obs, facts)


def _facts(
    row: AcStartupEpisode,
    reason: str | None,
    is_assessed: bool,
    is_consistent: bool,
) -> EventFacts:
    return EventFacts(
        str(row.id),
        str(row.batch_id),
        str(row.room_id),
        row.started_at.isoformat(),
        row.complied_at.isoformat() if row.complied_at else None,
        "+".join(sorted(row.running_set)),
        row.outcome,
        reason is not None,
        reason,
        is_assessed,
        is_consistent,
        json.dumps(row.readings, ensure_ascii=False, sort_keys=True),
        row.created_at.isoformat(),
        row.updated_at.isoformat(),
    )

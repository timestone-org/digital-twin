"""房间当前生效开机模型的选定规则与生效时间线维护。

同一房间可能存在多份预测配置：优先启用自动发布的开机配置，其次最近更新或
采用的可用开机配置。变更在业务事务内追加记录，供开机事件按时刻反查当时版本。
"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import (
    ac_model_crud,
    room_model_history_crud,
    workflow_binding,
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelPublication,
    AcWorkflowBinding,
    RoomStartupModelHistory,
)
from platform_server.apps.hvac.prediction_modes import includes_startup
from platform_server.apps.hvac.schemas.ac_workflow_binding import (
    AcWorkflowBindingOut,
    AcWorkflowBindingsIn,
)
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    TimelineSnapshot,
    parse_snapshot,
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_room_shutdown_model_timeline import (
    sync_room_shutdown_model_history,
)
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowTargets,
    load_targets,
    save_bindings,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
    regressions_by_id,
)

STARTUP_KIND = "hvac_startup"

__all__ = [
    "STARTUP_KIND",
    "ActiveStartupModel",
    "TimelineSnapshot",
    "parse_snapshot",
    "resolve_active_startup_model",
    "save_bindings_and_record",
    "seed_missing_room_histories",
    "snapshot_bindings",
    "sync_all_room_model_histories",
    "sync_room_model_history",
]


@dataclass(frozen=True)
class ActiveStartupModel:
    """房间当前生效的开机预测配置及其适用冻结版本。"""

    model_id: uuid.UUID
    targets: WorkflowTargets
    bindings_snapshot: list[dict[str, object]]


async def resolve_active_startup_model(
    session: AsyncSession, room_id: uuid.UUID, timezone: str
) -> ActiveStartupModel | None:
    """按房间规则选出当前唯一生效且具备可用开机工作流的配置。

    优先启用自动发布的配置，其次按最近更新时间、最近训练时间与 ID 降序。
    Args: session, room_id, timezone。
    """
    candidates = await _ordered_startup_models(session, room_id)
    for model in candidates:
        targets = await load_targets(session, model.id, timezone)
        if targets is None:
            continue
        startup_map = _startup_versions_of(targets)
        if startup_map:
            return ActiveStartupModel(
                model_id=model.id,
                targets=targets,
                bindings_snapshot=snapshot_bindings(startup_map),
            )
    return None


async def sync_room_model_history(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    actor: str,
    timezone: str | None = None,
    effective_at: datetime | None = None,
    resolved: ActiveStartupModel | None = None,
) -> RoomStartupModelHistory | None:
    """房间生效开机模型发生变化时，在同一事务内追加一条时间线快照。

    Args: session, room_id, actor, timezone, effective_at, resolved。
    """
    model_id, snapshot = (
        (resolved.model_id, resolved.bindings_snapshot)
        if resolved is not None
        else await _current_state(session, room_id, timezone)
    )
    latest = await room_model_history_crud.latest(session, room_id)
    if latest is None and model_id is None:
        return None
    if (
        latest is not None
        and latest.model_id == model_id
        and latest.bindings_json == snapshot
    ):
        return None
    row = RoomStartupModelHistory(
        room_id=room_id,
        effective_at=effective_at or utcnow(),
        model_id=model_id,
        bindings_json=snapshot,
        updated_by=actor,
    )
    session.add(row)
    await session.flush()
    return row


async def sync_all_room_model_histories(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    actor: str,
    timezone: str | None = None,
    effective_at: datetime | None = None,
) -> None:
    """在同一事务内同步房间开机与关机两份生效模型时间线。

    Args: session, room_id, actor, timezone, effective_at。
    """
    await sync_room_model_history(
        session,
        room_id,
        actor=actor,
        timezone=timezone,
        effective_at=effective_at,
    )
    await sync_room_shutdown_model_history(
        session,
        room_id,
        actor=actor,
        timezone=timezone,
        effective_at=effective_at,
    )


async def save_bindings_and_record(
    session: AsyncSession,
    model_id: uuid.UUID,
    payload: AcWorkflowBindingsIn,
    *,
    timezone: str,
    actor: str,
) -> list[AcWorkflowBindingOut]:
    """保存工作流绑定并在同一事务同步房间生效开机与关机模型时间线。

    Args: session, model_id, payload, timezone, actor。
    """
    saved = await save_bindings(
        session, model_id, payload, timezone=timezone, actor=actor
    )
    model = await ac_model_crud.get(session, model_id)
    if model is not None:
        await sync_all_room_model_histories(
            session, model.room_id, actor=actor, timezone=timezone
        )
    return saved


async def seed_missing_room_histories(sessions: Sessions, timezone: str) -> int:
    """为尚无时间线的存量配置房间幂等补记一条上线基线。

    Args: sessions, timezone。
    """
    async with sessions.session() as session:
        existing = await room_model_history_crud.rooms_with_history(session)
        room_ids = await _rooms_with_startup_models(session)
        seeded = 0
        now = utcnow()
        for room_id in sorted(room_ids - existing):
            created = await sync_room_model_history(
                session,
                room_id,
                actor="system:bootstrap",
                timezone=timezone,
                effective_at=now,
            )
            if created is not None:
                seeded += 1
        return seeded


async def _current_state(
    session: AsyncSession, room_id: uuid.UUID, timezone: str | None
) -> tuple[uuid.UUID | None, list[dict[str, object]]]:
    if timezone is not None:
        active = await resolve_active_startup_model(session, room_id, timezone)
        if active is None:
            return None, []
        return active.model_id, active.bindings_snapshot
    return await _current_state_from_bindings(session, room_id)


async def _current_state_from_bindings(
    session: AsyncSession, room_id: uuid.UUID
) -> tuple[uuid.UUID | None, list[dict[str, object]]]:
    """不校验外库配置指纹时，按未归档可服务的开机绑定选当前生效模型。

    Args: session, room_id。
    """
    candidates = await _ordered_startup_models(session, room_id)
    for model in candidates:
        rows = await workflow_binding.list_for_model(session, model.id)
        startup_rows = [row for row in rows if row.kind == STARTUP_KIND]
        if not startup_rows:
            continue
        versions = await regressions_by_id(
            session, {row.model_version_id for row in startup_rows}
        )
        serving = {tuple(sorted(group)) for group in model.serving_sets}
        mapping = _mapping_from_rows(startup_rows, versions, serving)
        if mapping:
            return model.id, snapshot_bindings(mapping)
    return None, []


def _mapping_from_rows(
    rows: list[workflow_binding.WorkflowBindingRow],
    versions: dict[uuid.UUID, FrozenRegression],
    serving: set[tuple[str, ...]],
) -> dict[tuple[str, ...], uuid.UUID]:
    """将绑定行映射为作用域到版本标识的字典，过滤不在服务组合内的精确组合。

    Args: rows, versions, serving。
    """
    found: dict[tuple[str, ...], uuid.UUID] = {}
    for row in rows:
        if row.model_version_id not in versions:
            continue
        if isinstance(row, AcWorkflowBinding):
            scope: tuple[str, ...] = (row.serial,) if row.serial else ()
        else:
            scope = tuple(sorted(row.running_set))
            if scope not in serving:
                continue
        found[scope] = row.model_version_id
    return found


def _startup_versions_of(
    targets: WorkflowTargets,
) -> dict[tuple[str, ...], uuid.UUID]:
    return {
        scope: version.id
        for (kind, scope), version in targets.targets.items()
        if kind == STARTUP_KIND
    }


async def _ordered_startup_models(
    session: AsyncSession, room_id: uuid.UUID
) -> list[AcModel]:
    models = list(
        (
            await session.scalars(
                select(AcModel).where(AcModel.room_id == room_id)
            )
        ).all()
    )
    startup_models = [
        model for model in models if includes_startup(model.prediction_mode)
    ]
    if not startup_models:
        return []
    pubs = await _enabled_publications(
        session, [model.id for model in startup_models]
    )
    return sorted(
        startup_models,
        key=lambda model: (
            model.id in pubs,
            model.updated_at,
            model.trained_at is not None,
            model.trained_at or model.created_at,
            str(model.id),
        ),
        reverse=True,
    )


async def _enabled_publications(
    session: AsyncSession, model_ids: list[uuid.UUID]
) -> set[uuid.UUID]:
    if not model_ids:
        return set()
    rows = await session.scalars(
        select(AcModelPublication.model_id).where(
            AcModelPublication.model_id.in_(model_ids),
            AcModelPublication.is_enabled.is_(True),
        )
    )
    return set(rows.all())


async def _rooms_with_startup_models(
    session: AsyncSession,
) -> set[uuid.UUID]:
    rows = await session.execute(
        select(AcModel.room_id, AcModel.prediction_mode)
    )
    return {room_id for room_id, mode in rows.all() if includes_startup(mode)}

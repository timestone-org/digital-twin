"""房间当前生效关机首次失标模型的选定规则与生效时间线维护。

与 `ac_room_model_timeline.py` 同口径：优先启用自动发布的关机配置，其次按
更新时间、训练时间与 ID 降序。变更在业务事务内追加，供关机事件按时刻反查版本。
"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import (
    room_shutdown_model_history_crud,
    workflow_binding,
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelPublication,
    AcWorkflowBinding,
    RoomShutdownModelHistory,
)
from platform_server.apps.hvac.prediction_modes import (
    includes_shutdown,
    includes_startup,
)
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    TimelineSnapshot,
    parse_snapshot,
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowTargets,
    load_targets,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
    regressions_by_id,
)

SHUTDOWN_LOSS_KIND = "hvac_shutdown_loss"  # 关机首次失标工作流用途标识


@dataclass(frozen=True)
class ActiveShutdownModel:
    """房间当前生效的关机首次失标预测配置及其适用冻结版本。"""

    model_id: uuid.UUID
    targets: WorkflowTargets
    bindings_snapshot: list[dict[str, object]]


def parse_shutdown_snapshot(row: RoomShutdownModelHistory) -> TimelineSnapshot:
    """反序列化关机模型时间线行的绑定映射。Args: row。"""
    return parse_snapshot(row)


async def resolve_active_shutdown_model(
    session: AsyncSession, room_id: uuid.UUID, timezone: str
) -> ActiveShutdownModel | None:
    """选出房间当前唯一生效且具备可用关机失标工作流的配置。

    Args: session, room_id, timezone。
    """
    candidates = await _ordered_shutdown_models(session, room_id)
    for model in candidates:
        targets = await load_targets(session, model.id, timezone)
        if targets is None:
            continue
        shutdown_map = shutdown_versions_of(targets)
        if shutdown_map:
            return ActiveShutdownModel(
                model_id=model.id,
                targets=targets,
                bindings_snapshot=snapshot_bindings(shutdown_map),
            )
    return None


async def record_shutdown_model_history(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    model_id: uuid.UUID | None,
    snapshot: list[dict[str, object]],
    actor: str,
    effective_at: datetime | None = None,
) -> RoomShutdownModelHistory | None:
    """关机生效模型或绑定快照发生变化时追加一条时间线记录。

    Args: session, room_id, model_id, snapshot, actor, effective_at。
    """
    latest = await room_shutdown_model_history_crud.latest(session, room_id)
    if latest is None and model_id is None:
        return None
    if (
        latest is not None
        and latest.model_id == model_id
        and latest.bindings_json == snapshot
    ):
        return None
    row = RoomShutdownModelHistory(
        room_id=room_id,
        effective_at=effective_at or utcnow(),
        model_id=model_id,
        bindings_json=snapshot,
        updated_by=actor,
    )
    session.add(row)
    await session.flush()
    return row


async def sync_room_shutdown_model_history(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    actor: str,
    timezone: str | None = None,
    effective_at: datetime | None = None,
    resolved: ActiveShutdownModel | None = None,
) -> RoomShutdownModelHistory | None:
    """房间生效关机模型发生变化时，在同一事务内追加一条时间线快照。

    Args: session, room_id, actor, timezone, effective_at, resolved。
    """
    model_id, snapshot = (
        (resolved.model_id, resolved.bindings_snapshot)
        if resolved is not None
        else await _current_state(session, room_id, timezone)
    )
    return await record_shutdown_model_history(
        session,
        room_id,
        model_id=model_id,
        snapshot=snapshot,
        actor=actor,
        effective_at=effective_at,
    )


async def seed_missing_shutdown_room_histories(
    sessions: Sessions, timezone: str
) -> int:
    """为尚无时间线的存量关机配置房间幂等补记上线基线。

    Args: sessions, timezone。
    """
    async with sessions.session() as session:
        existing = await room_shutdown_model_history_crud.rooms_with_history(
            session
        )
        room_ids = await _rooms_with_shutdown_models(session)
        seeded = 0
        now = utcnow()
        for room_id in sorted(room_ids - existing):
            created = await sync_room_shutdown_model_history(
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
    """解析房间当前生效关机模型及绑定快照。Args: session, room_id, timezone。"""
    if timezone is not None:
        active = await resolve_active_shutdown_model(session, room_id, timezone)
        if active is None:
            return None, []
        return active.model_id, active.bindings_snapshot
    return await _current_state_from_bindings(session, room_id)


async def _current_state_from_bindings(
    session: AsyncSession, room_id: uuid.UUID
) -> tuple[uuid.UUID | None, list[dict[str, object]]]:
    """不校验外库配置指纹时，按未归档可服务的关机绑定选当前生效模型。

    Args: session, room_id。
    """
    candidates = await _ordered_shutdown_models(session, room_id)
    for model in candidates:
        rows = await workflow_binding.list_for_model(session, model.id)
        shutdown_rows = [row for row in rows if row.kind == SHUTDOWN_LOSS_KIND]
        if not shutdown_rows:
            continue
        versions = await regressions_by_id(
            session, {row.model_version_id for row in shutdown_rows}
        )
        serving = (
            {tuple(sorted(group)) for group in model.serving_sets}
            if includes_startup(model.prediction_mode)
            else None
        )
        mapping = shutdown_mapping_from_rows(shutdown_rows, versions, serving)
        if mapping:
            return model.id, snapshot_bindings(mapping)
    return None, []


def shutdown_mapping_from_rows(
    rows: list[workflow_binding.WorkflowBindingRow],
    versions: dict[uuid.UUID, FrozenRegression],
    serving: set[tuple[str, ...]] | None,
) -> dict[tuple[str, ...], uuid.UUID]:
    """将关机绑定行映射为作用域到版本标识的字典，启用开机模式时校验服务组合。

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
            if serving is not None and scope not in serving:
                continue
        found[scope] = row.model_version_id
    return found


def shutdown_versions_of(
    targets: WorkflowTargets,
) -> dict[tuple[str, ...], uuid.UUID]:
    """从工作流目标中提取关机首次失标绑定的作用域版本映射。Args: targets。"""
    return {
        scope: version.id
        for (kind, scope), version in targets.targets.items()
        if kind == SHUTDOWN_LOSS_KIND
    }


async def _ordered_shutdown_models(
    session: AsyncSession, room_id: uuid.UUID
) -> list[AcModel]:
    """按发布态与最近更新时间降序返回房间关机候选模型。

    Args: session, room_id。
    """
    models = list(
        (
            await session.scalars(
                select(AcModel).where(AcModel.room_id == room_id)
            )
        ).all()
    )
    shutdown_models = [
        model for model in models if includes_shutdown(model.prediction_mode)
    ]
    if not shutdown_models:
        return []
    pubs = await _enabled_publications(
        session, [model.id for model in shutdown_models]
    )
    return sorted(
        shutdown_models,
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
    """查询指定模型集合中启用了自动发布的模型标识。

    Args: session, model_ids。
    """
    if not model_ids:
        return set()
    rows = await session.scalars(
        select(AcModelPublication.model_id).where(
            AcModelPublication.model_id.in_(model_ids),
            AcModelPublication.is_enabled.is_(True),
        )
    )
    return set(rows.all())


async def _rooms_with_shutdown_models(
    session: AsyncSession,
) -> set[uuid.UUID]:
    """查询所有包含关机预测配置的房间标识集合。Args: session。"""
    rows = await session.execute(
        select(AcModel.room_id, AcModel.prediction_mode)
    )
    return {room_id for room_id, mode in rows.all() if includes_shutdown(mode)}

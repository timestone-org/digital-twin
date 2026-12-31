"""房间当前生效关机首次失标模型的选定规则与生效时间线维护。

与 `ac_room_model_timeline.py` 同口径：优先启用自动发布的关机配置，其次按
更新时间、训练时间与 ID 降序。变更在业务事务内追加，供关机事件按时刻反查版本。
"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    room_shutdown_model_history_crud,
    workflow_binding,
)
from platform_server.apps.hvac.models import AcModel, RoomShutdownModelHistory
from platform_server.apps.hvac.prediction_modes import (
    includes_shutdown,
    includes_startup,
)
from platform_server.apps.hvac.services._prediction_pipeline_base import (
    ActiveModelSpec,
    BindingStateSpec,
    HistoryWriteRequest,
    current_state_from_binding_rows,
    mapping_from_binding_rows,
    ordered_room_models,
    record_room_model_history,
    resolve_active_room_model,
    rooms_with_mode,
    seed_missing_room_model_histories,
    versions_for_kind,
)
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    TimelineSnapshot,
    parse_snapshot,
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


def _build_shutdown_history_row(
    *,
    room_id: uuid.UUID,
    effective_at: datetime,
    model_id: uuid.UUID | None,
    bindings_json: list[dict[str, object]],
    updated_by: str,
) -> RoomShutdownModelHistory:
    """构造关机模型时间线持久化行。

    Args: room_id, effective_at, model_id, bindings_json, updated_by。
    """
    return RoomShutdownModelHistory(
        room_id=room_id,
        effective_at=effective_at,
        model_id=model_id,
        bindings_json=bindings_json,
        updated_by=updated_by,
    )


def parse_shutdown_snapshot(row: RoomShutdownModelHistory) -> TimelineSnapshot:
    """反序列化关机模型时间线行的绑定映射。Args: row。"""
    return parse_snapshot(row)


async def resolve_active_shutdown_model(
    session: AsyncSession, room_id: uuid.UUID, timezone: str
) -> ActiveShutdownModel | None:
    """选出房间当前唯一生效且具备可用关机失标工作流的配置。

    Args: session, room_id, timezone。
    """
    spec = ActiveModelSpec(
        ordered_models=_ordered_shutdown_models,
        load_targets_fn=load_targets,
        kind=SHUTDOWN_LOSS_KIND,
        build_active=ActiveShutdownModel,
    )
    return await resolve_active_room_model(session, room_id, timezone, spec)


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
    return await record_room_model_history(
        session,
        room_id,
        HistoryWriteRequest(
            model_id=model_id,
            snapshot=snapshot,
            actor=actor,
            effective_at=effective_at,
        ),
        latest_fn=room_shutdown_model_history_crud.latest,
        build_row=_build_shutdown_history_row,
    )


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
    return await seed_missing_room_model_histories(
        sessions,
        timezone,
        rooms_with_history_fn=(
            room_shutdown_model_history_crud.rooms_with_history
        ),
        target_rooms_fn=_rooms_with_shutdown_models,
        sync_fn=sync_room_shutdown_model_history,
    )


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
    spec = BindingStateSpec(
        ordered_models=_ordered_shutdown_models,
        load_versions=regressions_by_id,
        kind=SHUTDOWN_LOSS_KIND,
        should_filter_serving=lambda model: includes_startup(
            model.prediction_mode
        ),
    )
    return await current_state_from_binding_rows(session, room_id, spec)


def shutdown_mapping_from_rows(
    rows: list[workflow_binding.WorkflowBindingRow],
    versions: dict[uuid.UUID, FrozenRegression],
    serving: set[tuple[str, ...]] | None,
) -> dict[tuple[str, ...], uuid.UUID]:
    """将关机绑定行映射为作用域到版本标识的字典，启用开机模式时校验服务组合。

    Args: rows, versions, serving。
    """
    return mapping_from_binding_rows(rows, versions, serving)


def shutdown_versions_of(
    targets: WorkflowTargets,
) -> dict[tuple[str, ...], uuid.UUID]:
    """从工作流目标中提取关机首次失标绑定的作用域版本映射。Args: targets。"""
    return versions_for_kind(targets, SHUTDOWN_LOSS_KIND)


async def _ordered_shutdown_models(
    session: AsyncSession, room_id: uuid.UUID
) -> list[AcModel]:
    """按发布态与最近更新时间降序返回房间关机候选模型。

    Args: session, room_id。
    """
    return await ordered_room_models(
        session, room_id, includes_mode=includes_shutdown
    )


async def _rooms_with_shutdown_models(
    session: AsyncSession,
) -> set[uuid.UUID]:
    """查询所有包含关机预测配置的房间标识集合。Args: session。"""
    return await rooms_with_mode(session, includes_mode=includes_shutdown)

"""房间当前生效开机模型的选定规则与生效时间线维护。

同一房间可能存在多份预测配置：优先启用自动发布的开机配置，其次最近更新或
采用的可用开机配置。变更在业务事务内追加记录，供开机事件按时刻反查当时版本。
"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    room_model_history_crud,
    workflow_binding,
)
from platform_server.apps.hvac.models import AcModel, RoomStartupModelHistory
from platform_server.apps.hvac.prediction_modes import (
    includes_shutdown,
    includes_startup,
)
from platform_server.apps.hvac.schemas.ac_workflow_binding import (
    AcWorkflowBindingOut,
    AcWorkflowBindingsIn,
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
    room_models_and_publications,
    rooms_with_mode,
    seed_missing_room_model_histories,
    sort_room_models,
    versions_for_kind,
)
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    TimelineSnapshot,
    parse_snapshot,
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_room_shutdown_model_timeline import (
    SHUTDOWN_LOSS_KIND,
    record_shutdown_model_history,
    shutdown_versions_of,
)
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowTargets,
    load_targets,
    save_bindings_with_context,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
    regressions_by_id,
)

STARTUP_KIND = "hvac_startup"  # 开机预测工作流用途标识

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


def _build_startup_history_row(
    *,
    room_id: uuid.UUID,
    effective_at: datetime,
    model_id: uuid.UUID | None,
    bindings_json: list[dict[str, object]],
    updated_by: str,
) -> RoomStartupModelHistory:
    """构造开机模型时间线持久化行。

    Args: room_id, effective_at, model_id, bindings_json, updated_by。
    """
    return RoomStartupModelHistory(
        room_id=room_id,
        effective_at=effective_at,
        model_id=model_id,
        bindings_json=bindings_json,
        updated_by=updated_by,
    )


async def resolve_active_startup_model(
    session: AsyncSession, room_id: uuid.UUID, timezone: str
) -> ActiveStartupModel | None:
    """按房间规则选出当前唯一生效且具备可用开机工作流的配置。

    优先启用自动发布的配置，其次按最近更新时间、最近训练时间与 ID 降序。
    Args: session, room_id, timezone。
    """
    spec = ActiveModelSpec(
        ordered_models=_ordered_startup_models,
        load_targets_fn=load_targets,
        kind=STARTUP_KIND,
        build_active=ActiveStartupModel,
    )
    return await resolve_active_room_model(session, room_id, timezone, spec)


async def _record_startup_history(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    model_id: uuid.UUID | None,
    snapshot: list[dict[str, object]],
    actor: str,
    effective_at: datetime | None = None,
) -> RoomStartupModelHistory | None:
    """开机生效模型或绑定快照发生变化时追加一条时间线记录。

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
        latest_fn=room_model_history_crud.latest,
        build_row=_build_startup_history_row,
    )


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
    return await _record_startup_history(
        session,
        room_id,
        model_id=model_id,
        snapshot=snapshot,
        actor=actor,
        effective_at=effective_at,
    )


async def sync_all_room_model_histories(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    actor: str,
    timezone: str | None = None,
    effective_at: datetime | None = None,
    configuration: RoomConfiguration | None = None,
) -> None:
    """在单趟查询与同一事务内同步房间开机与关机两份生效模型时间线。

    Args: session, room_id, actor, timezone, effective_at, configuration。
    """
    models, published = await _room_models_and_publications(session, room_id)
    startup_candidates = _sort_models(
        [model for model in models if includes_startup(model.prediction_mode)],
        published,
    )
    shutdown_candidates = _sort_models(
        [model for model in models if includes_shutdown(model.prediction_mode)],
        published,
    )
    if timezone is not None:
        startup_state, shutdown_state = await _resolve_states_with_targets(
            session,
            startup_candidates,
            shutdown_candidates,
            timezone=timezone,
            configuration=configuration,
        )
    else:
        startup_state, shutdown_state = await _resolve_states_from_bindings(
            session, startup_candidates, shutdown_candidates
        )
    await _record_startup_history(
        session,
        room_id,
        model_id=startup_state[0],
        snapshot=startup_state[1],
        actor=actor,
        effective_at=effective_at,
    )
    await record_shutdown_model_history(
        session,
        room_id,
        model_id=shutdown_state[0],
        snapshot=shutdown_state[1],
        actor=actor,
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
    model, configuration, saved = await save_bindings_with_context(
        session, model_id, payload, timezone=timezone, actor=actor
    )
    await sync_all_room_model_histories(
        session,
        model.room_id,
        actor=actor,
        timezone=timezone,
        configuration=configuration,
    )
    return saved


async def seed_missing_room_histories(sessions: Sessions, timezone: str) -> int:
    """为尚无时间线的存量配置房间幂等补记一条上线基线。

    Args: sessions, timezone。
    """
    return await seed_missing_room_model_histories(
        sessions,
        timezone,
        rooms_with_history_fn=room_model_history_crud.rooms_with_history,
        target_rooms_fn=_rooms_with_startup_models,
        sync_fn=sync_room_model_history,
    )


async def _resolve_states_with_targets(
    session: AsyncSession,
    startup_candidates: list[AcModel],
    shutdown_candidates: list[AcModel],
    *,
    timezone: str,
    configuration: RoomConfiguration | None,
) -> tuple[
    tuple[uuid.UUID | None, list[dict[str, object]]],
    tuple[uuid.UUID | None, list[dict[str, object]]],
]:
    """基于工作流目标单趟解析房间开机与关机当前生效状态。

    Args: session, startup_candidates, shutdown_candidates, timezone,
        configuration。
    """
    resolved_config = configuration
    targets_cache: dict[uuid.UUID, WorkflowTargets | None] = {}

    async def targets_for(model: AcModel) -> WorkflowTargets | None:
        """按模型缓存并加载可用工作流目标。Args: model。"""
        nonlocal resolved_config
        if model.id in targets_cache:
            return targets_cache[model.id]
        targets = await load_targets(
            session,
            model.id,
            timezone,
            model=model,
            configuration=resolved_config,
        )
        if targets is not None and resolved_config is None:
            resolved_config = targets.configuration
        targets_cache[model.id] = targets
        return targets

    startup_state = await _first_target_state(
        startup_candidates, targets_for, _startup_versions_of
    )
    shutdown_state = await _first_target_state(
        shutdown_candidates, targets_for, shutdown_versions_of
    )
    return startup_state, shutdown_state


async def _first_target_state(
    candidates: list[AcModel],
    targets_for: Callable[[AcModel], Awaitable[WorkflowTargets | None]],
    extract: Callable[[WorkflowTargets], dict[tuple[str, ...], uuid.UUID]],
) -> tuple[uuid.UUID | None, list[dict[str, object]]]:
    """从有序候选模型中选出首个具备目标用途绑定的生效快照。

    Args: candidates, targets_for, extract。
    """
    for model in candidates:
        targets = await targets_for(model)
        if targets is None:
            continue
        mapping = extract(targets)
        if mapping:
            return model.id, snapshot_bindings(mapping)
    return None, []


async def _resolve_states_from_bindings(
    session: AsyncSession,
    startup_candidates: list[AcModel],
    shutdown_candidates: list[AcModel],
) -> tuple[
    tuple[uuid.UUID | None, list[dict[str, object]]],
    tuple[uuid.UUID | None, list[dict[str, object]]],
]:
    """不校验配置指纹时复用绑定与版本查询解析开机与关机生效状态。

    Args: session, startup_candidates, shutdown_candidates。
    """
    rows_cache: dict[uuid.UUID, list[workflow_binding.WorkflowBindingRow]] = {}
    versions_cache: dict[uuid.UUID, FrozenRegression] = {}
    fetched_ids: set[uuid.UUID] = set()

    async def rows_for(
        model_id: uuid.UUID,
    ) -> list[workflow_binding.WorkflowBindingRow]:
        """按模型缓存并加载全部工作流绑定行。Args: model_id。"""
        if model_id not in rows_cache:
            rows_cache[model_id] = await workflow_binding.list_for_model(
                session, model_id
            )
        return rows_cache[model_id]

    async def versions_for(
        version_ids: set[uuid.UUID],
    ) -> dict[uuid.UUID, FrozenRegression]:
        """按版本标识缓存并补查未加载的冻结回归版本。Args: version_ids。"""
        missing = version_ids - fetched_ids
        if missing:
            versions_cache.update(await regressions_by_id(session, missing))
            fetched_ids.update(missing)
        return versions_cache

    startup_state = await _first_binding_state(
        startup_candidates,
        rows_for,
        versions_for,
        kind=STARTUP_KIND,
        is_shutdown=False,
    )
    shutdown_state = await _first_binding_state(
        shutdown_candidates,
        rows_for,
        versions_for,
        kind=SHUTDOWN_LOSS_KIND,
        is_shutdown=True,
    )
    return startup_state, shutdown_state


async def _first_binding_state(
    candidates: list[AcModel],
    rows_for: Callable[
        [uuid.UUID], Awaitable[list[workflow_binding.WorkflowBindingRow]]
    ],
    versions_for: Callable[
        [set[uuid.UUID]], Awaitable[dict[uuid.UUID, FrozenRegression]]
    ],
    *,
    kind: str,
    is_shutdown: bool,
) -> tuple[uuid.UUID | None, list[dict[str, object]]]:
    """从有序候选模型中按绑定行选出首个具备有效版本的生效快照。

    Args: candidates, rows_for, versions_for, kind, is_shutdown。
    """
    for model in candidates:
        rows = [row for row in await rows_for(model.id) if row.kind == kind]
        if not rows:
            continue
        versions = await versions_for({row.model_version_id for row in rows})
        serving = (
            {tuple(sorted(group)) for group in model.serving_sets}
            if not is_shutdown or includes_startup(model.prediction_mode)
            else None
        )
        mapping = mapping_from_binding_rows(rows, versions, serving)
        if mapping:
            return model.id, snapshot_bindings(mapping)
    return None, []


async def _current_state(
    session: AsyncSession, room_id: uuid.UUID, timezone: str | None
) -> tuple[uuid.UUID | None, list[dict[str, object]]]:
    """解析房间当前生效开机模型及绑定快照。Args: session, room_id, timezone。"""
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
    spec = BindingStateSpec(
        ordered_models=_ordered_startup_models,
        load_versions=regressions_by_id,
        kind=STARTUP_KIND,
        should_filter_serving=lambda _model: True,
    )
    return await current_state_from_binding_rows(session, room_id, spec)


def _startup_versions_of(
    targets: WorkflowTargets,
) -> dict[tuple[str, ...], uuid.UUID]:
    """从工作流目标中提取开机预测绑定的作用域版本映射。Args: targets。"""
    return versions_for_kind(targets, STARTUP_KIND)


def _sort_models(
    models: list[AcModel], published: set[uuid.UUID]
) -> list[AcModel]:
    """按自动发布启用态、更新时间、训练时间与标识降序排列候选模型。

    Args: models, published。
    """
    return sort_room_models(models, published)


async def _room_models_and_publications(
    session: AsyncSession, room_id: uuid.UUID
) -> tuple[list[AcModel], set[uuid.UUID]]:
    """一次查询房间全部预测配置及其中启用自动发布的模型集合。

    Args: session, room_id。
    """
    return await room_models_and_publications(session, room_id)


async def _ordered_startup_models(
    session: AsyncSession, room_id: uuid.UUID
) -> list[AcModel]:
    """按发布态与最近更新时间降序返回房间开机候选模型。

    Args: session, room_id。
    """
    return await ordered_room_models(
        session, room_id, includes_mode=includes_startup
    )


async def _rooms_with_startup_models(
    session: AsyncSession,
) -> set[uuid.UUID]:
    """查询所有包含开机预测配置的房间标识集合。Args: session。"""
    return await rooms_with_mode(session, includes_mode=includes_startup)

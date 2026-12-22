"""提供大屏整树布局替换服务，执行统一校验并保持既有标识。"""

import uuid

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from platform_server.apps.dashboard.crud import binding_crud, node_crud
from platform_server.apps.dashboard.errors import ClientKeyTaken
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas import (
    DashboardOut,
    ReplaceLayoutIn,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    present_dashboard,
    require_version,
)
from platform_server.apps.dashboard.services.layout_plan import (
    LayoutPlan,
    binding_values,
    build_plan,
    in_parent_first_order,
    node_values,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    load_state,
    record_snapshot,
)
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
    collect_issues,
    raise_if_invalid,
)

_logger = get_logger("platform.dashboard.layout")


async def apply_layout_plan(
    session: AsyncSession,
    *,
    dashboard: Dashboard,
    state: DashboardState,
    plan: LayoutPlan,
) -> None:
    """在事务内将已校验的布局计划原子写入节点与绑定表。

    Args: session, dashboard, state, plan。
    """
    doomed = await _vacate_removed(session, state=state, plan=plan)
    await _write_nodes(session, dashboard=dashboard, state=state, plan=plan)
    await _park_moved_bindings(session, state=state, plan=plan)
    _write_bindings(session, state=state, plan=plan)
    await _flush(session)
    await node_crud.delete_by_ids(session, doomed)


async def replace_layout(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: ReplaceLayoutIn,
    context: ValidationContext,
    caller_id: uuid.UUID | None = None,
) -> DashboardOut:
    """替换指定大屏的整棵节点与绑定树并推进版本号。

    Args: session, dashboard_id, payload, context, caller_id。
    """
    dashboard = await locked_dashboard(session, dashboard_id)
    require_version(dashboard, payload.expected_version)
    state = await load_state(session, dashboard.id)
    plan = build_plan(payload)
    raise_if_invalid(
        await collect_issues(
            nodes=plan.node_drafts(),
            bindings=plan.binding_drafts(state),
            context=context,
            session=session,
        )
    )
    record_snapshot(
        session,
        dashboard=dashboard,
        state=state,
        source_action="pre_layout",
        created_by=caller_id,
    )
    await apply_layout_plan(
        session, dashboard=dashboard, state=state, plan=plan
    )
    if payload.schema_version is not None:
        dashboard.schema_version = payload.schema_version
    bump_version(dashboard)
    await _flush(session)
    _logger.info(
        "dashboard_layout_replaced",
        "整树已替换",
        dashboard_id=str(dashboard.id),
        node_count=len(plan.nodes),
    )
    return await present_dashboard(session, dashboard)


async def _vacate_removed(
    session: AsyncSession, *, state: DashboardState, plan: LayoutPlan
) -> list[uuid.UUID]:
    """移除未保留绑定并清理待删节点的键与父子引用。

    Args: session, state, plan。
    """
    kept_nodes = plan.node_ids()
    doomed = {node.id for node in state.nodes if node.id not in kept_nodes}
    for node in state.nodes:
        if node.id in doomed:
            node.client_key = None
        elif node.parent_id in doomed:
            node.parent_id = None
    await _flush(session)
    kept_bindings = plan.binding_ids()
    await binding_crud.delete_by_ids(
        session,
        sorted(
            item.id for item in state.bindings if item.id not in kept_bindings
        ),
    )
    return sorted(doomed)


async def _park_moved_bindings(
    session: AsyncSession, *, state: DashboardState, plan: LayoutPlan
) -> None:
    """为发生槽位或节点迁移的绑定暂存过渡槽键以避免冲突。

    Args: session, state, plan。
    """
    known = {item.id: item for item in state.bindings}
    parked = False
    for planned in plan.nodes:
        for binding in planned.bindings:
            current = known.get(binding.binding_id)
            if current is None:
                continue
            if (
                current.field_key != binding.entry.field_key
                or current.node_id != binding.node_id
            ):
                current.field_key = f"~{current.id.hex}"
                parked = True
    if parked:
        await _flush(session)


async def _park_rekeyed_nodes(
    session: AsyncSession,
    *,
    known: dict[uuid.UUID, DashboardNode],
    plan: LayoutPlan,
) -> None:
    """清空即将变更稳定键的旧节点键以避免冲突。

    Args: session, known, plan。
    """
    parked = False
    for planned in plan.nodes:
        existing = known.get(planned.node_id)
        if (
            existing is not None
            and existing.client_key is not None
            and existing.client_key != planned.entry.client_key
        ):
            existing.client_key = None
            parked = True
    if parked:
        await _flush(session)


async def _write_nodes(
    session: AsyncSession,
    *,
    dashboard: Dashboard,
    state: DashboardState,
    plan: LayoutPlan,
) -> None:
    """按计划写入节点的更新、新增与父子关系。

    Args: session, dashboard, state, plan。
    """
    known = {node.id: node for node in state.nodes}
    await _park_rekeyed_nodes(session, known=known, plan=plan)
    for planned in plan.nodes:
        existing = known.get(planned.node_id)
        if existing is not None:
            values = node_values(planned.entry)
            del values["parent_id"]
            node_crud.apply_changes(existing, values)
    await _flush(session)
    for planned in in_parent_first_order(plan.nodes):
        if planned.node_id not in known:
            node_crud.add(
                session,
                DashboardNode(
                    id=planned.node_id,
                    dashboard_id=dashboard.id,
                    **node_values(planned.entry),
                ),
            )
    await _flush(session)
    for planned in plan.nodes:
        existing = known.get(planned.node_id)
        if existing is not None:
            existing.parent_id = planned.entry.parent_id
    await _flush(session)


def _write_bindings(
    session: AsyncSession, *, state: DashboardState, plan: LayoutPlan
) -> None:
    """按计划写入全部新增与变更绑定。

    Args: session, state, plan。
    """
    known = {item.id: item for item in state.bindings}
    for planned in plan.nodes:
        for binding in planned.bindings:
            values = {
                **binding_values(binding.entry),
                "node_id": binding.node_id,
            }
            current = known.get(binding.binding_id)
            if current is None:
                binding_crud.add(
                    session,
                    DashboardBinding(id=binding.binding_id, **values),
                )
            else:
                binding_crud.apply_changes(current, values)


async def _flush(session: AsyncSession) -> None:
    """刷新布局写入并将唯一键冲突转为业务异常。

    Args: session。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        raise ClientKeyTaken("同一张大屏里 client_key 或绑定槽撞了") from error

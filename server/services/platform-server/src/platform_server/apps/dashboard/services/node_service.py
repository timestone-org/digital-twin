"""提供大屏单个节点的查询、创建、更新与删除业务服务。"""

import uuid
from dataclasses import replace

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import FieldError
from lib.logging import get_logger
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.crud import binding_crud, node_crud
from platform_server.apps.dashboard.errors import (
    ClientKeyTaken,
    LayoutInvalid,
    NodeNotFound,
)
from platform_server.apps.dashboard.models import Dashboard, DashboardNode
from platform_server.apps.dashboard.schemas import (
    NodeCreateIn,
    NodeOut,
    NodeUpdateIn,
)
from platform_server.apps.dashboard.schemas.dashboard import (
    MAX_NODES_PER_DASHBOARD,
)
from platform_server.apps.dashboard.services.binding_remap import (
    apply_db_binding_remap,
    plan_binding_remap,
    snapshots_from_models,
)
from platform_server.apps.dashboard.services.changes import given_changes
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    require_dashboard,
)
from platform_server.apps.dashboard.services.drafts import NodeDraft
from platform_server.apps.dashboard.services.presenters import to_node_out
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    binding_drafts,
    build_snapshot_document,
    load_state,
    node_drafts,
    record_snapshot,
)
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
    collect_issues,
    raise_if_invalid,
)

_logger = get_logger("platform.dashboard.node")


async def list_nodes(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    module_type: str | None = None,
    client_key: str | None = None,
) -> list[NodeOut]:
    """查询大屏下的节点列表并支持按模块类型与自定义键过滤。

    Args: session, dashboard_id, module_type, client_key。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    state = await load_state(session, dashboard.id)
    return [
        to_node_out(node, bindings=state.bindings_of(node.id))
        for node in state.nodes
        if (module_type is None or node.module_type == module_type)
        and (client_key is None or node.client_key == client_key)
    ]


async def get_node(session: AsyncSession, node_id: uuid.UUID) -> NodeOut:
    """查询单个大屏节点及其绑定的详情。

    Args: session, node_id。
    """
    node = await require_node(session, node_id)
    bindings = await binding_crud.list_by_nodes(session, [node.id])
    return to_node_out(node, bindings=bindings)


async def create_node(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: NodeCreateIn,
    context: ValidationContext,
) -> NodeOut:
    """在指定大屏下创建新节点并执行结构校验。

    Args: session, dashboard_id, payload, context。
    """
    dashboard = await locked_dashboard(session, dashboard_id)
    nodes = await node_crud.list_by_dashboard(session, dashboard.id)
    state = DashboardState(nodes=nodes, bindings=[])
    _raise_if_full(state)
    node = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        parent_id=payload.parent_id,
        client_key=payload.client_key,
        module_type=payload.module_type,
        x_px=payload.x_px,
        y_px=payload.y_px,
        width_px=payload.width_px,
        height_px=payload.height_px,
        z_index=payload.z_index,
        is_visible=payload.is_visible,
        config_json=payload.config_json,
    )
    await _check(state=state, node=node, context=context)
    node_crud.add(session, node)
    bump_version(dashboard)
    await _flush(session)
    _logger.info("dashboard_node_created", "节点已创建", node_id=str(node.id))
    return to_node_out(node, bindings=[])


def _raise_if_full(state: DashboardState) -> None:
    """校验大屏节点数量是否已达到允许上限。

    Args: state。
    """
    if len(state.nodes) < MAX_NODES_PER_DASHBOARD:
        return
    raise LayoutInvalid(
        "节点树不合法",
        details=(
            FieldError(
                field="nodes",
                code="node_limit_reached",
                message=f"一张大屏最多 {MAX_NODES_PER_DASHBOARD} 个节点",
            ),
        ),
    )


async def update_node(
    session: AsyncSession,
    *,
    node_id: uuid.UUID,
    payload: NodeUpdateIn,
    context: ValidationContext,
) -> NodeOut:
    """更新指定大屏节点的属性并执行完整性校验。

    Args: session, node_id, payload, context。
    """
    node, dashboard = await locked_node(session, node_id)
    state = await load_state(session, dashboard.id)
    previous_module = node.module_type
    previous_config = node.config_json
    pre_document = build_snapshot_document(dashboard, state)
    changes = given_changes(payload)
    node_bindings = state.bindings_of(node.id)
    remap_plan = (
        plan_binding_remap(
            node.module_type,
            previous_config,
            changes["config_json"],
            snapshots_from_models(node_bindings),
        )
        if "config_json" in changes
        and previous_module == changes.get("module_type", previous_module)
        else None
    )
    if changes:
        record_snapshot(
            session,
            dashboard=dashboard,
            state=state,
            source_action="pre_node_update",
            document=pre_document,
        )
    node_crud.apply_changes(node, changes)
    if remap_plan is not None and remap_plan.has_changes:
        await apply_db_binding_remap(session, node_bindings, remap_plan)
    await _check(
        state=state,
        node=node,
        context=context,
        has_module_changed=previous_module != node.module_type,
    )
    bump_version(dashboard)
    await _flush(session)
    _logger.info("dashboard_node_updated", "节点已更新", node_id=str(node.id))
    return to_node_out(node, bindings=state.bindings_of(node.id))


async def delete_node(session: AsyncSession, *, node_id: uuid.UUID) -> None:
    """删除指定大屏节点及其关联子树。

    Args: session, node_id。
    """
    node, dashboard = await locked_node(session, node_id)
    bump_version(dashboard)
    _logger.info("dashboard_node_deleted", "节点已删除", node_id=str(node.id))
    await node_crud.delete(session, node)


async def require_node(
    session: AsyncSession, node_id: uuid.UUID
) -> DashboardNode:
    """获取指定节点，不存在时抛出未找到错误。

    Args: session, node_id。
    """
    node = await node_crud.get(session, node_id)
    if node is None:
        raise NodeNotFound("画布节点不存在")
    return node


async def locked_node(
    session: AsyncSession, node_id: uuid.UUID
) -> tuple[DashboardNode, Dashboard]:
    """获取节点及其所属大屏并确保写入期间的状态一致。

    Args: session, node_id。
    """
    dashboard_id = await node_crud.dashboard_id_of(session, node_id)
    if dashboard_id is None:
        raise NodeNotFound("画布节点不存在")
    dashboard = await locked_dashboard(session, dashboard_id)
    return await require_node(session, node_id), dashboard


async def _check(
    *,
    state: DashboardState,
    node: DashboardNode,
    context: ValidationContext,
    has_module_changed: bool = False,
) -> None:
    """校验节点变更后的整棵节点树及其既有绑定。

    Args: state, node, context, has_module_changed。
    """
    draft = NodeDraft(
        node_id=node.id,
        parent_id=node.parent_id,
        client_key=node.client_key,
        module_type=node.module_type,
        field_path="",
    )
    raise_if_invalid(
        await collect_issues(
            nodes=node_drafts(state.nodes, replaced=draft),
            bindings=[
                replace(
                    binding, should_check_compute_details=has_module_changed
                )
                for binding in binding_drafts(state.bindings_of(node.id))
            ],
            context=context,
        )
    )


async def _flush(session: AsyncSession) -> None:
    """提交会话待写变更并将唯一键冲突映射为领域错误。

    Args: session。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        raise ClientKeyTaken("同一张大屏里已有这个 client_key") from error

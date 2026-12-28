"""提供大屏导出、导入与复制功能。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import FieldError
from lib.logging import get_logger
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.crud import (
    binding_crud,
    dashboard_crud,
    node_crud,
)
from platform_server.apps.dashboard.errors import (
    ExportPayloadInvalid,
    ImportTargetMismatch,
)
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas import DashboardOut
from platform_server.apps.dashboard.schemas.transfer import (
    COPY_NAME_SUFFIX,
    ComputedBindingWarningOut,
    DashboardExportIn,
    DashboardExportOut,
    DashboardImportIn,
    DashboardImportOut,
    DuplicateDashboardIn,
    ExportBindingIn,
    ExportNodeIn,
    UnresolvedBindingOut,
)
from platform_server.apps.dashboard.services.binding_rules import (
    COMPUTE_WARNING_CODES,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    present_dashboard,
    require_dashboard,
)
from platform_server.apps.dashboard.services.drafts import (
    BindingDraft,
    NodeDraft,
)
from platform_server.apps.dashboard.services.export_nodes import (
    derived_client_keys,
    export_node,
)
from platform_server.apps.dashboard.services.interaction_transfer import (
    export_node_references,
    import_node_references,
)
from platform_server.apps.dashboard.services.project_service import (
    require_project,
)
from platform_server.apps.dashboard.services.state import load_state
from platform_server.apps.dashboard.services.transfer_bindings import (
    ExportOptions,
    without_point_bindings,
)
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
    collect_issues,
    raise_if_invalid,
)

_logger = get_logger("platform.dashboard.transfer")

MAX_NAME_LENGTH = 64  # 大屏名称最大长度
TOLERATED_ISSUE_CODE = "point_not_found"  # 导入时允许记录但不阻断的校验问题码


@dataclass(frozen=True)
class PlannedBinding:
    """表示导入计划中的一条绑定定义。"""

    binding_id: uuid.UUID
    entry: ExportBindingIn
    field_path: str


@dataclass(frozen=True)
class PlannedNode:
    """表示导入计划中的一个节点及其绑定定义。"""

    node_id: uuid.UUID
    parent_id: uuid.UUID | None
    entry: ExportNodeIn
    field_path: str
    bindings: list[PlannedBinding]


async def export_loaded_dashboard(
    session: AsyncSession,
    *,
    dashboard: Dashboard,
    options: ExportOptions | None = None,
) -> DashboardExportOut:
    """将已加载的大屏导出为完整配置文档。

    Args: session, dashboard, options。
    """
    state = await load_state(session, dashboard.id)
    keys = derived_client_keys(state.nodes)
    chrome = export_node_references(dashboard.chrome_json, keys)
    document = DashboardExportOut(
        schema_version=dashboard.schema_version,
        name=dashboard.name,
        description=dashboard.description,
        design_width=dashboard.design_width,
        design_height=dashboard.design_height,
        theme_json=dashboard.theme_json,
        chrome_json=chrome,
        nodes=[
            export_node(
                node,
                client_key=keys[node.id],
                parent_key=(
                    None if node.parent_id is None else keys[node.parent_id]
                ),
                bindings=state.bindings_of(node.id),
            )
            for node in state.nodes
        ],
    )
    if options is not None and not options.should_include_point_bindings:
        document.nodes = without_point_bindings(
            document.nodes, catalog=options.catalog
        )
    return document


async def export_dashboard(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    options: ExportOptions | None = None,
) -> DashboardExportOut:
    """导出指定大屏的完整配置文档。

    Args: session, dashboard_id, options。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    return await export_loaded_dashboard(
        session, dashboard=dashboard, options=options
    )


async def _import_core(
    session: AsyncSession,
    payload: DashboardImportIn,
    *,
    context: ValidationContext,
) -> tuple[
    DashboardOut,
    list[UnresolvedBindingOut],
    list[ComputedBindingWarningOut],
]:
    """执行大屏导入写库流程并返回完整大屏响应与告警明细。

    Args: session, payload, context。
    """
    project = await require_project(
        session, payload.project_id, lock="key_share"
    )
    target = await _overwrite_target(
        session,
        project_id=project.id,
        target_dashboard_id=payload.target_dashboard_id,
    )
    document = payload.payload
    if not payload.should_include_point_bindings:
        document = document.model_copy(
            update={
                "nodes": without_point_bindings(
                    document.nodes, catalog=context.catalog
                )
            }
        )
    planned = plan_import(document)
    node_ids = {node.entry.client_key: node.node_id for node in planned}
    chrome = import_node_references(
        document.chrome_json,
        node_ids,
        payload.interaction_node_map,
    )
    document = document.model_copy(update={"chrome_json": chrome})
    unresolved, computed = await _import_warnings(planned, context=context)
    dashboard = await _prepare_dashboard(
        session,
        project_id=project.id,
        payload=document,
        target=target,
        name=payload.new_name,
    )
    await _write(session, dashboard=dashboard, planned=planned)
    _logger.info(
        "dashboard_imported",
        "大屏已导入",
        dashboard_id=str(dashboard.id),
        node_count=len(planned),
        unresolved_count=len(unresolved),
    )
    return await present_dashboard(session, dashboard), unresolved, computed


async def import_dashboard(
    session: AsyncSession,
    payload: DashboardImportIn,
    *,
    context: ValidationContext,
) -> DashboardImportOut:
    """将大屏文档导入为新大屏或覆盖指定大屏。

    Args: session, payload, context。
    """
    presented, unresolved, computed = await _import_core(
        session, payload, context=context
    )
    return _with_unresolved(presented, unresolved, computed)


async def duplicate_dashboard(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: DuplicateDashboardIn,
    context: ValidationContext,
) -> DashboardOut:
    """复制指定大屏到目标项目。

    Args: session, dashboard_id, payload, context。
    """
    source = await require_dashboard(session, dashboard_id)
    document = await export_loaded_dashboard(session, dashboard=source)
    copied, _unresolved, _computed = await _import_core(
        session,
        DashboardImportIn(
            project_id=payload.target_project_id or source.project_id,
            payload=document,
            new_name=payload.new_name or copy_name(source.name),
            should_include_point_bindings=payload.should_include_point_bindings,
        ),
        context=context,
    )
    _logger.info(
        "dashboard_duplicated",
        "大屏已复制",
        dashboard_id=str(copied.id),
        source_dashboard_id=str(source.id),
    )
    return copied


def copy_name(name: str) -> str:
    """生成带副本后缀且不超过长度上限的大屏名称。

    Args: name。
    """
    room = MAX_NAME_LENGTH - len(COPY_NAME_SUFFIX)
    return f"{name[:room]}{COPY_NAME_SUFFIX}"


def plan_import(payload: DashboardExportIn) -> list[PlannedNode]:
    """为导入文档中的节点和绑定分配标识并建立父子关系。

    Args: payload。
    """
    node_ids = _claim_node_ids(payload.nodes)
    return [
        PlannedNode(
            node_id=node_ids[entry.client_key],
            parent_id=_parent_id(entry, node_ids, f"nodes[{index}]"),
            entry=entry,
            field_path=f"nodes[{index}]",
            bindings=_plan_bindings(entry, f"nodes[{index}]"),
        )
        for index, entry in enumerate(payload.nodes)
    ]


def in_parent_first_order(planned: Sequence[PlannedNode]) -> list[PlannedNode]:
    """按父节点优先顺序排列导入节点。

    Args: planned。
    """
    ordered: list[PlannedNode] = []
    placed: set[uuid.UUID] = set()
    pending = list(planned)
    while pending:
        ready = [
            item
            for item in pending
            if item.parent_id is None or item.parent_id in placed
        ]
        if not ready:
            ordered.extend(pending)
            break
        ordered.extend(ready)
        placed.update(item.node_id for item in ready)
        pending = [item for item in pending if item.node_id not in placed]
    return ordered


def node_drafts(planned: Sequence[PlannedNode]) -> list[NodeDraft]:
    """将导入计划转换为节点校验草稿列表。

    Args: planned。
    """
    return [
        NodeDraft(
            node_id=item.node_id,
            parent_id=item.parent_id,
            client_key=item.entry.client_key,
            module_type=item.entry.module_type,
            field_path=item.field_path,
        )
        for item in planned
    ]


def binding_drafts(planned: Sequence[PlannedNode]) -> list[BindingDraft]:
    """将导入计划转换为绑定校验草稿列表。

    Args: planned。
    """
    return [
        BindingDraft(
            node_id=item.node_id,
            field_key=binding.entry.field_key,
            source_kind=binding.entry.source_kind,
            field_path=binding.field_path,
            node_key=binding.entry.node_key,
            compute_json=binding.entry.compute_json,
            detail_json=binding.entry.detail_json,
            static_value_json=binding.entry.static_value_json,
            has_static_value=binding.entry.static_value_json is not None,
            should_check_compute_details=True,
        )
        for item in planned
        for binding in item.bindings
    ]


def point_key_of(entry: ExportBindingIn) -> str:
    """获取导入绑定所引用的点位标识。

    Args: entry。
    """
    if entry.source_kind == "archive":
        raw = (entry.detail_json or {}).get("node_key")
        return raw if isinstance(raw, str) else ""
    return entry.node_key or ""


def _claim_node_ids(nodes: Sequence[ExportNodeIn]) -> dict[str, uuid.UUID]:
    """为导入节点分配唯一标识，键重复时抛出异常。

    Args: nodes。
    """
    claimed: dict[str, uuid.UUID] = {}
    for index, entry in enumerate(nodes):
        if entry.client_key in claimed:
            raise ExportPayloadInvalid(
                "导入包里有重复的 client_key",
                details=(
                    FieldError(
                        field=f"nodes[{index}].client_key",
                        code="client_key_duplicated",
                        message=f"包里已经有这个键：{entry.client_key}",
                    ),
                ),
            )
        claimed[entry.client_key] = uuid7()
    return claimed


def _parent_id(
    entry: ExportNodeIn, node_ids: Mapping[str, uuid.UUID], field_path: str
) -> uuid.UUID | None:
    """解析导入节点对应的父节点标识。

    Args: entry, node_ids, field_path。
    """
    if entry.parent_key is None:
        return None
    parent = node_ids.get(entry.parent_key)
    if parent is None:
        raise ExportPayloadInvalid(
            "导入包里的父节点指向了包外的 client_key",
            details=(
                FieldError(
                    field=f"{field_path}.parent_key",
                    code="parent_key_not_found",
                    message=f"包里没有这个键：{entry.parent_key}",
                ),
            ),
        )
    return parent


def _plan_bindings(
    entry: ExportNodeIn, field_path: str
) -> list[PlannedBinding]:
    """为单个节点生成导入绑定计划列表。

    Args: entry, field_path。
    """
    return [
        PlannedBinding(
            binding_id=uuid7(),
            entry=item,
            field_path=f"{field_path}.bindings[{index}]",
        )
        for index, item in enumerate(entry.bindings)
    ]


async def _overwrite_target(
    session: AsyncSession,
    *,
    project_id: uuid.UUID,
    target_dashboard_id: uuid.UUID | None,
) -> Dashboard | None:
    """获取待覆盖的目标大屏，归属不匹配时抛出异常。

    Args: session, project_id, target_dashboard_id。
    """
    if target_dashboard_id is None:
        return None
    dashboard = await locked_dashboard(session, target_dashboard_id)
    if dashboard.project_id != project_id:
        raise ImportTargetMismatch("要覆盖的大屏不在这个项目下")
    return dashboard


async def _prepare_dashboard(
    session: AsyncSession,
    *,
    project_id: uuid.UUID,
    payload: DashboardExportIn,
    target: Dashboard | None,
    name: str | None,
) -> Dashboard:
    """准备待写入的新大屏或清空待覆盖大屏的现有节点。

    Args: session, project_id, payload, target, name。
    """
    dashboard = target
    if dashboard is None:
        dashboard = Dashboard(project_id=project_id, name=name or payload.name)
        dashboard_crud.add(session, dashboard)
    else:
        dashboard.name = name or dashboard.name
        await _clear_nodes(session, dashboard.id)
        bump_version(dashboard)
    _apply_document(dashboard, payload)
    await session.flush()
    return dashboard


def _apply_document(dashboard: Dashboard, payload: DashboardExportIn) -> None:
    """将导入文档的基础配置写入大屏对象。

    Args: dashboard, payload。
    """
    dashboard.description = payload.description
    dashboard.design_width = payload.design_width
    dashboard.design_height = payload.design_height
    dashboard.theme_json = payload.theme_json
    dashboard.chrome_json = payload.chrome_json
    dashboard.schema_version = payload.schema_version


async def _clear_nodes(session: AsyncSession, dashboard_id: uuid.UUID) -> None:
    """删除指定大屏下的现有节点。

    Args: session, dashboard_id。
    """
    existing = await node_crud.list_by_dashboard(session, dashboard_id)
    await node_crud.delete_by_ids(session, [node.id for node in existing])
    await session.flush()


async def _write(
    session: AsyncSession,
    *,
    dashboard: Dashboard,
    planned: Sequence[PlannedNode],
) -> None:
    """将导入计划中的节点和绑定写入大屏。

    Args: session, dashboard, planned。
    """
    for item in in_parent_first_order(planned):
        node_crud.add(
            session,
            DashboardNode(
                id=item.node_id, dashboard_id=dashboard.id, **_node_values(item)
            ),
        )
    await session.flush()
    _write_bindings(session, planned=planned)
    await session.flush()


def _write_bindings(
    session: AsyncSession, *, planned: Sequence[PlannedNode]
) -> None:
    """将导入计划中的所有绑定写入数据库。

    Args: session, planned。
    """
    for item in planned:
        for binding in item.bindings:
            binding_crud.add(
                session,
                DashboardBinding(
                    id=binding.binding_id,
                    node_id=item.node_id,
                    **_binding_values(binding.entry),
                ),
            )


def _node_values(item: PlannedNode) -> dict[str, Any]:
    """提取导入节点的持久化字段字典。

    Args: item。
    """
    return {
        "parent_id": item.parent_id,
        "client_key": item.entry.client_key,
        "module_type": item.entry.module_type,
        "x_px": item.entry.x_px,
        "y_px": item.entry.y_px,
        "width_px": item.entry.width_px,
        "height_px": item.entry.height_px,
        "z_index": item.entry.z_index,
        "is_visible": item.entry.is_visible,
        "config_json": item.entry.config_json,
    }


def _binding_values(entry: ExportBindingIn) -> dict[str, Any]:
    """提取导入绑定的持久化字段字典。

    Args: entry。
    """
    return {
        "field_key": entry.field_key,
        "source_kind": entry.source_kind,
        "node_key": entry.node_key,
        "static_value_json": entry.static_value_json,
        "compute_json": entry.compute_json,
        "detail_json": entry.detail_json,
        "transform_json": entry.transform_json,
    }


async def _import_warnings(
    planned: Sequence[PlannedNode], *, context: ValidationContext
) -> tuple[list[UnresolvedBindingOut], list[ComputedBindingWarningOut]]:
    """校验导入计划并收集可容忍的未解析点位与计算绑定告警。

    Args: planned, context。
    """
    issues = await collect_issues(
        nodes=node_drafts(planned),
        bindings=binding_drafts(planned),
        context=context,
    )
    tolerated = COMPUTE_WARNING_CODES | {TOLERATED_ISSUE_CODE}
    raise_if_invalid([issue for issue in issues if issue.code not in tolerated])
    by_path = {
        binding.field_path: (item, binding)
        for item in planned
        for binding in item.bindings
    }
    unresolved: list[UnresolvedBindingOut] = []
    computed: list[ComputedBindingWarningOut] = []
    for issue in issues:
        if issue.code == TOLERATED_ISSUE_CODE:
            unresolved.append(
                _to_unresolved(by_path[_owner_path(issue.field)][1], issue.code)
            )
        else:
            path, _, suffix = issue.field.partition(".compute_json")
            item, binding = by_path[path]
            computed.append(
                ComputedBindingWarningOut(
                    node_client_key=item.entry.client_key,
                    module_type=item.entry.module_type,
                    field_key=binding.entry.field_key,
                    field=f"compute_json{suffix}",
                    reason=issue.code,
                    message=issue.message,
                )
            )
    return unresolved, computed


def _owner_path(field: str) -> str:
    """提取校验问题字段路径所属的绑定路径。

    Args: field。
    """
    return field.rsplit(".", maxsplit=1)[0]


def _to_unresolved(
    binding: PlannedBinding, reason: str
) -> UnresolvedBindingOut:
    """将绑定计划与原因码转换为未解析绑定响应对象。

    Args: binding, reason。
    """
    return UnresolvedBindingOut(
        node_key=point_key_of(binding.entry),
        field_key=binding.entry.field_key,
        source_kind=binding.entry.source_kind,
        reason=reason,
    )


def _with_unresolved(
    presented: DashboardOut,
    unresolved: Sequence[UnresolvedBindingOut],
    computed: Sequence[ComputedBindingWarningOut],
) -> DashboardImportOut:
    """将未解析绑定与计算绑定告警附加大屏响应对象。

    Args: presented, unresolved, computed。
    """
    return DashboardImportOut(
        id=presented.id,
        project_id=presented.project_id,
        name=presented.name,
        description=presented.description,
        design_width=presented.design_width,
        design_height=presented.design_height,
        row_version=presented.row_version,
        schema_version=presented.schema_version,
        is_public=presented.is_public,
        node_count=presented.node_count,
        created_at=presented.created_at,
        updated_at=presented.updated_at,
        theme_json=presented.theme_json,
        chrome_json=presented.chrome_json,
        nodes=presented.nodes,
        unresolved_bindings=list(unresolved),
        computed_binding_warnings=list(computed),
    )

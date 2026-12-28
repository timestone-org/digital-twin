"""提供大屏候选修改的统一影响分析、绑定重映射与全链路预检服务。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError, FieldError, ValidationFailed
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas import ReplaceLayoutIn
from platform_server.apps.dashboard.schemas.node_edits import NodeEdit
from platform_server.apps.dashboard.schemas.snapshot import (
    CandidateChangeSummaryOut,
    CandidateCheckIn,
    CandidateCheckOut,
    CandidateDashboardPatch,
    CandidateIssueOut,
)

__all__ = [
    "CandidateDashboardPatch",
    "check_candidate",
    "check_loaded_candidate",
]
from platform_server.apps.dashboard.services.binding_remap import (
    BindingSnapshot,
    plan_binding_remap,
)
from platform_server.apps.dashboard.services.candidate_refs import (
    check_dataset_bindings,
    check_interactions,
    make_issue,
)
from platform_server.apps.dashboard.services.candidate_rules import (
    extract_delta_impacts,
    shared_style_multi_node_impacts,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    require_dashboard,
)
from platform_server.apps.dashboard.services.drafts import (
    BindingDraft,
    NodeDraft,
)
from platform_server.apps.dashboard.services.edit_values import (
    apply_config_edit,
)
from platform_server.apps.dashboard.services.layout_plan import (
    LayoutPlan,
    build_plan,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    load_state,
)
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
    collect_issues,
)

_GEOMETRY_MAP = {  # 几何补丁键与模型属性名映射
    "x": "x_px",
    "y": "y_px",
    "w": "width_px",
    "h": "height_px",
    "z_index": "z_index",
    "is_visible": "is_visible",
}


@dataclass
class _CandidateState:
    """保存候选检查过程中推导出的目标节点、绑定与差异明细。"""

    node_drafts: list[NodeDraft]
    binding_drafts: list[BindingDraft]
    node_ids: set[uuid.UUID]
    client_keys: set[str]
    added_nodes: list[str] = field(default_factory=list[str])
    removed_nodes: list[str] = field(default_factory=list[str])
    updated_nodes: list[str] = field(default_factory=list[str])
    added_bindings: list[str] = field(default_factory=list[str])
    removed_bindings: list[str] = field(default_factory=list[str])
    updated_bindings: list[str] = field(default_factory=list[str])
    binding_remaps: list[dict[str, object]] = field(
        default_factory=list[dict[str, object]]
    )
    style_impacts: list[dict[str, object]] = field(
        default_factory=list[dict[str, object]]
    )


def _from_errors(errors: Sequence[FieldError]) -> list[CandidateIssueOut]:
    """将字段校验错误列表批量转换为阻断项。Args: errors。"""
    return [make_issue(item.field, item.code, item.message) for item in errors]


def _existing_drafts(
    state: DashboardState,
) -> tuple[list[NodeDraft], list[BindingDraft]]:
    """按全量校验口径从当前数据库状态构建节点与绑定草稿。Args: state。"""
    nodes = [
        NodeDraft(
            node_id=node.id,
            parent_id=node.parent_id,
            client_key=node.client_key,
            module_type=node.module_type,
            field_path=f"nodes[{node.id}]",
        )
        for node in state.nodes
    ]
    bindings = [
        BindingDraft(
            node_id=item.node_id,
            field_key=item.field_key,
            source_kind=item.source_kind,
            field_path=f"bindings[{item.id}]",
            node_key=item.node_key,
            compute_json=item.compute_json,
            detail_json=item.detail_json,
            static_value_json=item.static_value_json,
            has_static_value=item.static_value_json is not None,
            should_check_compute_details=True,
        )
        for item in state.bindings
    ]
    return nodes, bindings


def _metadata_diff(
    dashboard: Dashboard, payload: CandidateCheckIn
) -> tuple[dict[str, Any], list[str]]:
    """计算大屏元数据候选补丁变更字段并生成候选外观配置。

    Args: dashboard, payload。
    """
    chrome = deepcopy(dashboard.chrome_json or {})
    if payload.dashboard is None:
        return chrome, []
    patch = payload.dashboard.model_dump(exclude_unset=True)
    changed = sorted(
        key
        for key, value in patch.items()
        if getattr(dashboard, key, None) != value
    )
    if isinstance(patch.get("chrome_json"), dict):
        chrome = deepcopy(cast(dict[str, Any], patch["chrome_json"]))
    return chrome, changed


def _collect_style_impacts(
    delta: Mapping[str, Any],
    impacts: list[dict[str, object]],
    warnings: list[CandidateIssueOut],
) -> None:
    """提取 2D 局部修改产生的样式影响并为共享多机改动发出提示。

    Args: delta, impacts, warnings。
    """
    extracted = extract_delta_impacts(delta)
    impacts.extend(extracted)
    warnings.extend(
        make_issue(
            f"twin2d.styles[{item.style_id}]",
            "shared_style_multi_node_impact",
            f"共享样式 {item.style_id} 的修改将同时影响 "
            f"{item.affected_node_count} 台设备",
            severity="warning",
        )
        for item in shared_style_multi_node_impacts(extracted)
    )


@dataclass
class _EditCollector:
    """收集批量局部节点编辑推演产生的差异、影响与问题列表。"""

    blocking: list[CandidateIssueOut]
    warnings: list[CandidateIssueOut]
    remaps: list[dict[str, object]] = field(
        default_factory=list[dict[str, object]]
    )
    impacts: list[dict[str, object]] = field(
        default_factory=list[dict[str, object]]
    )
    updated_nodes: list[str] = field(default_factory=list[str])
    updated_bindings: list[str] = field(default_factory=list[str])


def _apply_single_edit(
    node: DashboardNode,
    edit: NodeEdit,
    bindings: list[dict[str, Any]],
    context: ValidationContext,
    collector: _EditCollector,
) -> None:
    """在内存副本上校验并应用单条节点编辑、样式影响与绑定重映射。

    Args: node, edit, bindings, context, collector。
    """
    previous_config = deepcopy(node.config_json or {})
    try:
        next_config, delta = apply_config_edit(
            previous_config, edit, node.module_type, context.catalog
        )
    except ValidationFailed as error:
        collector.blocking.extend(_from_errors(error.details))
        return
    _collect_style_impacts(delta, collector.impacts, collector.warnings)
    node_bindings = [item for item in bindings if item["node_id"] == node.id]
    snapshots = [
        BindingSnapshot(
            str(item["id"]),
            str(item["field_key"]),
            str(item["source_kind"]),
            cast(dict[str, Any] | None, item["compute_json"]),
        )
        for item in node_bindings
    ]
    try:
        remap_plan = plan_binding_remap(
            node.module_type, previous_config, next_config, snapshots
        )
    except ValidationFailed as error:
        collector.blocking.extend(_from_errors(error.details))
        return
    shape = edit.geometry.model_dump(exclude_none=True, by_alias=True)
    has_geom = any(
        getattr(node, _GEOMETRY_MAP[k]) != v for k, v in shape.items()
    )
    if has_geom or next_config != previous_config or remap_plan.has_changes:
        collector.updated_nodes.append(str(node.id))
    if not remap_plan.has_changes:
        return
    collector.remaps.extend(remap_plan.to_dicts())
    for item in node_bindings:
        key = str(item["id"])
        if key in remap_plan.field_key_updates:
            item["field_key"] = remap_plan.field_key_updates[key]
            collector.updated_bindings.append(f"{node.id}:{item['field_key']}")
        if key in remap_plan.compute_updates:
            item["compute_json"] = deepcopy(remap_plan.compute_updates[key])
            collector.updated_bindings.append(f"{node.id}:{item['field_key']}")


def _apply_edits_candidate(
    state: DashboardState,
    payload: CandidateCheckIn,
    context: ValidationContext,
    blocking: list[CandidateIssueOut],
    warnings: list[CandidateIssueOut],
) -> _CandidateState:
    """推演批量局部节点编辑产生的新绑定草稿、样式影响与迁移明细。

    Args: state, payload, context, blocking, warnings。
    """
    nodes_by_id = {node.id: node for node in state.nodes}
    bindings: list[dict[str, Any]] = [
        {
            "id": item.id,
            "node_id": item.node_id,
            "field_key": item.field_key,
            "source_kind": item.source_kind,
            "node_key": item.node_key,
            "compute_json": deepcopy(item.compute_json),
            "detail_json": deepcopy(item.detail_json),
            "static_value_json": deepcopy(item.static_value_json),
        }
        for item in state.bindings
    ]
    collector = _EditCollector(blocking=blocking, warnings=warnings)
    for index, edit in enumerate(payload.edits):
        node = nodes_by_id.get(edit.node_id)
        if node is None:
            blocking.append(
                make_issue(
                    f"edits[{index}].node_id",
                    "node_not_found",
                    f"节点 {edit.node_id} 不在当前大屏内",
                )
            )
            continue
        _apply_single_edit(node, edit, bindings, context, collector)
    node_drafts, _ = _existing_drafts(state)
    binding_drafts = [
        BindingDraft(
            node_id=cast(uuid.UUID, item["node_id"]),
            field_key=str(item["field_key"]),
            source_kind=str(item["source_kind"]),
            field_path=f"bindings[{item['id']}]",
            node_key=cast(str | None, item["node_key"]),
            compute_json=cast(dict[str, Any] | None, item["compute_json"]),
            detail_json=cast(dict[str, Any] | None, item["detail_json"]),
            static_value_json=item["static_value_json"],
            has_static_value=item["static_value_json"] is not None,
            should_check_compute_details=True,
        )
        for item in bindings
    ]
    return _CandidateState(
        node_drafts=node_drafts,
        binding_drafts=binding_drafts,
        node_ids={node.id for node in state.nodes},
        client_keys={n.client_key for n in state.nodes if n.client_key},
        updated_nodes=sorted(set(collector.updated_nodes)),
        updated_bindings=sorted(set(collector.updated_bindings)),
        binding_remaps=collector.remaps,
        style_impacts=collector.impacts,
    )


def _node_changed(node: DashboardNode, entry: Any) -> bool:
    """判断整树替换节点条目相对现有节点是否发生变更。Args: node, entry。"""
    return (
        node.parent_id != entry.parent_id
        or node.client_key != entry.client_key
        or node.module_type != entry.module_type
        or node.x_px != entry.x_px
        or node.y_px != entry.y_px
        or node.width_px != entry.width_px
        or node.height_px != entry.height_px
        or node.z_index != entry.z_index
        or node.is_visible != entry.is_visible
        or (node.config_json or {}) != (entry.config_json or {})
    )


def _binding_changed_against(
    previous: DashboardBinding, node_id: uuid.UUID, entry: Any
) -> bool:
    """判断计划绑定相对现有记录是否发生内容变化。

    Args: previous, node_id, entry。
    """
    return (
        previous.node_id != node_id
        or previous.field_key != entry.field_key
        or previous.source_kind != entry.source_kind
        or previous.node_key != entry.node_key
        or previous.static_value_json != entry.static_value_json
        or previous.compute_json != entry.compute_json
        or previous.detail_json != entry.detail_json
        or previous.transform_json != entry.transform_json
    )


def _diff_layout_plan(
    state: DashboardState,
    plan: LayoutPlan,
    warnings: list[CandidateIssueOut],
) -> tuple[list[str], list[str], list[str], list[str], list[str], list[str]]:
    """对比整树替换计划与现有状态，输出节点与绑定的增删改清单。

    Args: state, plan, warnings。
    """
    old_nodes = {node.id: node for node in state.nodes}
    old_bindings = {binding.id: binding for binding in state.bindings}
    new_node_ids = plan.node_ids()
    added_nodes = sorted(str(i) for i in new_node_ids if i not in old_nodes)
    removed_nodes = sorted(str(i) for i in old_nodes if i not in new_node_ids)
    warnings.extend(
        make_issue(
            f"nodes[{node_id}]",
            "removed_node_had_bindings",
            f"删除节点 {node_id} 将一并移除其 "
            f"{len(state.bindings_of(node_id))} 条绑定",
            severity="warning",
        )
        for node_id in old_nodes
        if node_id not in new_node_ids and state.bindings_of(node_id)
    )
    updated_nodes: list[str] = []
    added_bindings: list[str] = []
    updated_bindings: list[str] = []
    new_binding_ids: set[uuid.UUID] = set()
    for planned in plan.nodes:
        previous_node = old_nodes.get(planned.node_id)
        if previous_node is not None and _node_changed(
            previous_node, planned.entry
        ):
            updated_nodes.append(str(planned.node_id))
        for binding in planned.bindings:
            new_binding_ids.add(binding.binding_id)
            key = f"{binding.node_id}:{binding.entry.field_key}"
            previous_binding = old_bindings.get(binding.binding_id)
            if previous_binding is None:
                added_bindings.append(key)
            elif _binding_changed_against(
                previous_binding, binding.node_id, binding.entry
            ):
                updated_bindings.append(key)
    removed_bindings = sorted(
        f"{item.node_id}:{item.field_key}"
        for binding_id, item in old_bindings.items()
        if binding_id not in new_binding_ids
    )
    return (
        added_nodes,
        removed_nodes,
        sorted(updated_nodes),
        sorted(added_bindings),
        removed_bindings,
        sorted(updated_bindings),
    )


def _apply_layout_candidate(
    dashboard: Dashboard,
    state: DashboardState,
    payload: CandidateCheckIn,
    blocking: list[CandidateIssueOut],
    warnings: list[CandidateIssueOut],
) -> _CandidateState:
    """推演整树替换候选布局的节点/绑定增删改差异与草稿集合。

    Args: dashboard, state, payload, blocking, warnings。
    """
    layout_in = ReplaceLayoutIn(
        expected_version=payload.expected_version or dashboard.row_version,
        schema_version=(
            payload.dashboard.schema_version
            if payload.dashboard is not None
            else None
        ),
        nodes=payload.nodes or [],
    )
    try:
        plan = build_plan(layout_in)
    except AppError as error:
        blocking.extend(_from_errors(error.details))
        nodes, bindings = _existing_drafts(state)
        return _CandidateState(
            nodes,
            bindings,
            {n.id for n in state.nodes},
            {n.client_key for n in state.nodes if n.client_key},
        )
    diffs = _diff_layout_plan(state, plan, warnings)
    binding_drafts = [
        BindingDraft(
            node_id=b.node_id,
            field_key=b.entry.field_key,
            source_kind=b.entry.source_kind,
            field_path=b.field_path,
            node_key=b.entry.node_key,
            compute_json=b.entry.compute_json,
            detail_json=b.entry.detail_json,
            static_value_json=b.entry.static_value_json,
            has_static_value=b.entry.static_value_json is not None,
            should_check_compute_details=True,
        )
        for node in plan.nodes
        for b in node.bindings
    ]
    return _CandidateState(
        plan.node_drafts(),
        binding_drafts,
        plan.node_ids(),
        {n.entry.client_key for n in plan.nodes if n.entry.client_key},
        *diffs,
    )


def _project_candidate(
    dashboard: Dashboard,
    state: DashboardState,
    payload: CandidateCheckIn,
    context: ValidationContext,
    blocking: list[CandidateIssueOut],
    warnings: list[CandidateIssueOut],
) -> _CandidateState:
    """按请求模式推演候选大屏的节点、绑定与差异状态。

    Args: dashboard, state, payload, context, blocking, warnings。
    """
    if payload.edits:
        return _apply_edits_candidate(
            state, payload, context, blocking, warnings
        )
    if payload.nodes is not None:
        return _apply_layout_candidate(
            dashboard, state, payload, blocking, warnings
        )
    nodes, bindings = _existing_drafts(state)
    return _CandidateState(
        nodes,
        bindings,
        {node.id for node in state.nodes},
        {node.client_key for node in state.nodes if node.client_key},
    )


async def check_loaded_candidate(
    session: AsyncSession,
    *,
    dashboard: Dashboard,
    state: DashboardState,
    payload: CandidateCheckIn,
    context: ValidationContext,
) -> CandidateCheckOut:
    """基于已加载的大屏与状态执行只读影响分析与全链路校验，不写入数据库。

    Args: session, dashboard, state, payload, context。
    """
    blocking: list[CandidateIssueOut] = []
    warnings: list[CandidateIssueOut] = []
    if (
        payload.expected_version is not None
        and payload.expected_version != dashboard.row_version
    ):
        blocking.append(
            make_issue(
                "expected_version",
                "version_conflict",
                f"期望版本 {payload.expected_version} 与当前版本 "
                f"{dashboard.row_version} 不一致",
            )
        )
    candidate_chrome, metadata_fields = _metadata_diff(dashboard, payload)
    projected = _project_candidate(
        dashboard, state, payload, context, blocking, warnings
    )
    issues = await collect_issues(
        nodes=projected.node_drafts,
        bindings=projected.binding_drafts,
        context=context,
    )
    blocking.extend(_from_errors(issues))
    await check_dataset_bindings(
        session, projected.binding_drafts, blocking, warnings
    )
    interaction_refs = await check_interactions(
        session,
        chrome_json=candidate_chrome,
        node_ids=projected.node_ids,
        client_keys=projected.client_keys,
        blocking=blocking,
        warnings=warnings,
    )
    return CandidateCheckOut(
        dashboard_id=dashboard.id,
        current_version=dashboard.row_version,
        expected_version=payload.expected_version,
        is_ready=not blocking,
        blocking_issues=blocking,
        warnings=warnings,
        changes=CandidateChangeSummaryOut(
            added_node_ids=projected.added_nodes,
            removed_node_ids=projected.removed_nodes,
            updated_node_ids=projected.updated_nodes,
            added_binding_keys=projected.added_bindings,
            removed_binding_keys=projected.removed_bindings,
            updated_binding_keys=projected.updated_bindings,
            metadata_fields=metadata_fields,
        ),
        binding_remaps=projected.binding_remaps,
        style_impacts=projected.style_impacts,
        interaction_refs=interaction_refs,
    )


async def check_candidate(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: CandidateCheckIn,
    context: ValidationContext,
) -> CandidateCheckOut:
    """对大屏候选修改执行只读影响分析与全链路校验，不写入数据库。

    Args: session, dashboard_id, payload, context。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    state = await load_state(session, dashboard.id)
    return await check_loaded_candidate(
        session,
        dashboard=dashboard,
        state=state,
        payload=payload,
        context=context,
    )

"""提供样式复制、含绑定节点复制与容器子树复制（含内部引用重定向，DT-08）。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from copy import deepcopy
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from lib.errors import FieldError, ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.crud import binding_crud, node_crud
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas.authoring_ops import (
    CloneExternalRefOut,
    CloneNodeMappingOut,
    CloneNodesIn,
    CloneNodesOut,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    require_dashboard,
    require_version,
)
from platform_server.apps.dashboard.services.module_catalog import ModuleCatalog
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    load_state,
    record_snapshot,
)

_CARD_STYLE_KEY = "__cardStyle"  # 节点卡片外壳样式配置键


def _fail_clone(field: str, code: str, message: str) -> ValidationFailed:
    """构造带字段定位的节点克隆校验异常。Args: field, code, message。"""
    return ValidationFailed(
        "节点复制参数不合法",
        details=(FieldError(field=field, code=code, message=message),),
    )


def _extract_rule_targets(action: Mapping[str, Any]) -> list[str]:
    """提取联动动作中引用的全部目标节点标识。Args: action。"""
    action_type = str(action.get("type") or "")
    if action_type in {"show", "hide", "toggle"}:
        raw_targets = action.get("targets")
        if isinstance(raw_targets, list):
            return [
                str(item)
                for item in cast(list[object], raw_targets)
                if isinstance(item, str)
            ]
    if action_type == "setActive":
        collected: list[str] = []
        raw_groups = action.get("groups")
        if isinstance(raw_groups, list):
            for entry in cast(list[object], raw_groups):
                if not isinstance(entry, dict):
                    continue
                targets = cast(dict[str, Any], entry).get("targets")
                if isinstance(targets, list):
                    collected.extend(
                        str(item)
                        for item in cast(list[object], targets)
                        if isinstance(item, str)
                    )
        return collected
    if action_type == "openModal":
        target = action.get("target")
        return [target] if isinstance(target, str) and target else []
    return []


def _remap_set_active_groups(
    raw_groups: object, id_map: Mapping[str, str]
) -> None:
    """原地重写 setActive 联动分组中的目标节点标识。

    Args: raw_groups, id_map。
    """
    if not isinstance(raw_groups, list):
        return
    for entry in cast(list[object], raw_groups):
        if not isinstance(entry, dict):
            continue
        group_map = cast(dict[str, Any], entry)
        raw_targets = group_map.get("targets")
        if isinstance(raw_targets, list):
            group_map["targets"] = [
                id_map.get(str(item), str(item))
                for item in cast(list[object], raw_targets)
            ]


def _remap_rule_action(
    action: Mapping[str, Any], id_map: Mapping[str, str]
) -> dict[str, Any]:
    """按新旧节点映射表重写联动动作中的节点标识。Args: action, id_map。"""
    cloned = deepcopy(dict(action))
    action_type = str(cloned.get("type") or "")
    if action_type in {"show", "hide", "toggle"}:
        raw_targets = cloned.get("targets")
        if isinstance(raw_targets, list):
            cloned["targets"] = [
                id_map.get(str(item), str(item))
                for item in cast(list[object], raw_targets)
            ]
        return cloned
    if action_type == "setActive":
        _remap_set_active_groups(cloned.get("groups"), id_map)
        return cloned
    if action_type == "openModal":
        target = cloned.get("target")
        if isinstance(target, str) and target in id_map:
            cloned["target"] = id_map[target]
    return cloned


def _partition_interactions(
    chrome_json: Mapping[str, Any] | None, id_map: Mapping[str, str]
) -> tuple[list[dict[str, Any]], list[CloneExternalRefOut]]:
    """区分完全闭合于克隆组内的联动规则与跨组外部引用。

    Args: chrome_json, id_map。
    """
    raw_rules = (chrome_json or {}).get("interactions")
    if not isinstance(raw_rules, list):
        return [], []
    cloned_rules: list[dict[str, Any]] = []
    external_refs: list[CloneExternalRefOut] = []
    scope = set(id_map)
    for raw_rule in cast(list[object], raw_rules):
        if not isinstance(raw_rule, dict):
            continue
        rule = cast(dict[str, Any], raw_rule)
        source_map = rule.get("source")
        action_map = rule.get("action")
        if not isinstance(source_map, dict) or not isinstance(action_map, dict):
            continue
        source_id = str(cast(dict[str, Any], source_map).get("nodeId") or "")
        target_ids = _extract_rule_targets(cast(dict[str, Any], action_map))
        is_source_in = source_id in scope
        in_targets = [
            target_id for target_id in target_ids if target_id in scope
        ]
        out_targets = [
            target_id for target_id in target_ids if target_id not in scope
        ]
        rule_id = str(rule.get("id")) if rule.get("id") is not None else None
        if is_source_in and not out_targets:
            cloned_rules.append(
                {
                    **deepcopy(rule),
                    "id": str(uuid7()),
                    "source": {
                        **deepcopy(cast(dict[str, Any], source_map)),
                        "nodeId": id_map[source_id],
                    },
                    "action": _remap_rule_action(
                        cast(dict[str, Any], action_map), id_map
                    ),
                }
            )
        elif is_source_in and out_targets:
            external_refs.append(
                CloneExternalRefOut(
                    rule_id=rule_id,
                    direction="outgoing",
                    source_node_id=source_id,
                    target_node_ids=out_targets,
                    message="联动规则从克隆组指向组外节点，未自动复制改写",
                )
            )
        elif not is_source_in and in_targets:
            external_refs.append(
                CloneExternalRefOut(
                    rule_id=rule_id,
                    direction="incoming",
                    source_node_id=source_id,
                    target_node_ids=in_targets,
                    message="组外节点存在指向被克隆节点的联动规则，仍指向原节点",
                )
            )
    return cloned_rules, external_refs


def _collect_subtree_nodes(
    root_ids: Sequence[uuid.UUID],
    nodes_by_id: Mapping[uuid.UUID, DashboardNode],
    all_nodes: Sequence[DashboardNode],
    *,
    is_include_descendants: bool,
) -> list[DashboardNode]:
    """按广度优先顺序收集待克隆的根节点及其可选后代子树。

    Args: root_ids, nodes_by_id, all_nodes, is_include_descendants。
    """
    selected: list[DashboardNode] = []
    seen: set[uuid.UUID] = set()
    queue: list[uuid.UUID] = []
    for root_id in root_ids:
        if root_id not in nodes_by_id:
            raise _fail_clone(
                "source_node_ids",
                "unknown_node_id",
                f"源节点不在当前大屏内：{root_id}",
            )
        if root_id not in seen:
            seen.add(root_id)
            queue.append(root_id)
    while queue:
        current_id = queue.pop(0)
        node = nodes_by_id[current_id]
        selected.append(node)
        if not is_include_descendants:
            continue
        children = sorted(
            (item for item in all_nodes if item.parent_id == current_id),
            key=lambda item: (item.z_index, str(item.id)),
        )
        for child in children:
            if child.id not in seen:
                seen.add(child.id)
                queue.append(child.id)
    return selected


def _clone_style_only(
    dashboard: Dashboard,
    state: DashboardState,
    payload: CloneNodesIn,
    catalog: ModuleCatalog,
) -> tuple[CloneNodesOut, dict[uuid.UUID, dict[str, Any]]]:
    """仅复制源节点的卡片外壳与同模块观感配置键，不修改内容键与绑定。

    Args: dashboard, state, payload, catalog。
    """
    nodes_by_id = {node.id: node for node in state.nodes}
    source = nodes_by_id.get(payload.source_node_ids[0])
    if source is None:
        raise _fail_clone("source_node_ids", "unknown_node_id", "源节点不存在")
    source_config = source.config_json or {}
    source_look = catalog.look_keys(source.module_type)
    source_chrome = source_config.get(_CARD_STYLE_KEY)
    copied_keys: set[str] = set()
    skipped_keys: set[str] = set()
    warnings: list[str] = []
    updates: dict[uuid.UUID, dict[str, Any]] = {}
    for target_id in payload.target_node_ids:
        target = nodes_by_id.get(target_id)
        if target is None:
            raise _fail_clone(
                "target_node_ids",
                "unknown_node_id",
                f"目标节点不在当前大屏内：{target_id}",
            )
        next_config = deepcopy(target.config_json or {})
        target_manifest = catalog.find(target.module_type)
        if isinstance(source_chrome, dict):
            if target_manifest is not None and target_manifest.chrome == "bare":
                skipped_keys.add(_CARD_STYLE_KEY)
                warnings.append(
                    f"目标节点 {target.id}（{target.module_type}）无卡片外壳"
                )
            else:
                next_config[_CARD_STYLE_KEY] = deepcopy(
                    cast(dict[str, Any], source_chrome)
                )
                copied_keys.add(_CARD_STYLE_KEY)
        target_look = catalog.look_keys(target.module_type)
        for key in source_look:
            if key not in source_config:
                continue
            if key in target_look and target.module_type == source.module_type:
                next_config[key] = deepcopy(source_config[key])
                copied_keys.add(key)
            else:
                skipped_keys.add(key)
        updates[target.id] = next_config
    response = CloneNodesOut(
        dashboard_id=dashboard.id,
        mode=payload.mode,
        current_version=dashboard.row_version,
        saved_version=None,
        is_dry_run=payload.is_dry_run,
        node_mappings=[],
        updated_target_ids=list(updates),
        copied_style_keys=sorted(copied_keys),
        skipped_style_keys=sorted(skipped_keys),
        cloned_interaction_count=0,
        external_references=[],
        warnings=warnings,
    )
    return response, updates


def _unique_client_key(original: str | None, used_keys: set[str]) -> str | None:
    """为克隆节点生成不与既有节点冲突的新 client_key。

    Args: original, used_keys。
    """
    if not original:
        return None
    suffix = 1
    while True:
        candidate = f"{original}_copy_{suffix}"
        if candidate not in used_keys:
            used_keys.add(candidate)
            return candidate
        suffix += 1


async def clone_nodes(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: CloneNodesIn,
    catalog: ModuleCatalog,
    caller_id: uuid.UUID | None,
) -> CloneNodesOut:
    """执行只复制样式、复制含绑定模块或复制容器子树（含内部引用重定向）。

    Args: session, dashboard_id, payload, catalog, caller_id。
    """
    dashboard = (
        await require_dashboard(session, dashboard_id)
        if payload.is_dry_run
        else await locked_dashboard(session, dashboard_id)
    )
    if not payload.is_dry_run and payload.expected_version is not None:
        require_version(dashboard, payload.expected_version)
    if payload.mode == "style_only" and payload.is_dry_run:
        needed_ids = [payload.source_node_ids[0], *payload.target_node_ids]
        nodes = await node_crud.list_by_dashboard(
            session, dashboard.id, node_ids=needed_ids
        )
        state = DashboardState(nodes=nodes, bindings=[])
    else:
        state = await load_state(session, dashboard.id)
    if payload.mode == "style_only":
        response, updates = _clone_style_only(
            dashboard, state, payload, catalog
        )
        if not payload.is_dry_run and updates:
            record_snapshot(
                session,
                dashboard=dashboard,
                state=state,
                source_action="pre_edit",
                label="复制样式前自动备份",
                created_by=caller_id,
            )
            nodes_by_id = {node.id: node for node in state.nodes}
            for target_id, next_config in updates.items():
                target = nodes_by_id[target_id]
                target.config_json = next_config
                if hasattr(target, "_sa_instance_state"):
                    flag_modified(target, "config_json")
            bump_version(dashboard)
            await session.flush()
            response.saved_version = dashboard.row_version
            response.current_version = dashboard.row_version
        return response
    return await _clone_nodes_or_subtree(
        session, dashboard, state, payload, caller_id
    )


def _build_cloned_entities(
    dashboard: Dashboard,
    state: DashboardState,
    selected: Sequence[DashboardNode],
    new_ids: Mapping[uuid.UUID, uuid.UUID],
    payload: CloneNodesIn,
) -> tuple[
    list[CloneNodeMappingOut], list[DashboardNode], list[DashboardBinding]
]:
    """根据新旧标识映射构造克隆后的节点、绑定实体与映射明细。

    Args: dashboard, state, selected, new_ids, payload。
    """
    selected_ids = {node.id for node in selected}
    used_keys = {
        node.client_key for node in state.nodes if node.client_key is not None
    }
    max_z = max((node.z_index for node in state.nodes), default=0)
    mappings: list[CloneNodeMappingOut] = []
    new_nodes: list[DashboardNode] = []
    new_bindings: list[DashboardBinding] = []
    for index, node in enumerate(selected):
        cloned_id = new_ids[node.id]
        is_root = node.parent_id not in selected_ids
        parent_id = (
            payload.target_parent_id
            if is_root and payload.target_parent_id is not None
            else (
                node.parent_id
                if is_root
                else (new_ids[node.parent_id] if node.parent_id else None)
            )
        )
        source_bindings = (
            state.bindings_of(node.id) if payload.should_copy_bindings else ()
        )
        mappings.append(
            CloneNodeMappingOut(
                source_node_id=node.id,
                cloned_node_id=cloned_id,
                parent_id=parent_id,
                module_type=node.module_type,
                copied_binding_count=len(source_bindings),
            )
        )
        new_nodes.append(
            DashboardNode(
                id=cloned_id,
                dashboard_id=dashboard.id,
                parent_id=parent_id,
                client_key=_unique_client_key(node.client_key, used_keys),
                module_type=node.module_type,
                x_px=node.x_px + payload.offset_x if is_root else node.x_px,
                y_px=node.y_px + payload.offset_y if is_root else node.y_px,
                width_px=node.width_px,
                height_px=node.height_px,
                z_index=max_z + index + 1 if is_root else node.z_index,
                is_visible=node.is_visible,
                config_json=deepcopy(node.config_json or {}),
            )
        )
        new_bindings.extend(
            DashboardBinding(
                id=uuid7(),
                node_id=cloned_id,
                field_key=binding.field_key,
                source_kind=binding.source_kind,
                node_key=binding.node_key,
                static_value_json=deepcopy(binding.static_value_json),
                compute_json=deepcopy(binding.compute_json),
                detail_json=deepcopy(binding.detail_json),
                transform_json=deepcopy(binding.transform_json),
            )
            for binding in source_bindings
        )
    return mappings, new_nodes, new_bindings


async def _persist_cloned_entities(
    session: AsyncSession,
    dashboard: Dashboard,
    state: DashboardState,
    entities: tuple[
        Sequence[DashboardNode],
        Sequence[DashboardBinding],
        Sequence[dict[str, Any]],
    ],
    caller_id: uuid.UUID | None,
) -> int:
    """持久化克隆节点、绑定与闭合联动规则，留存前序快照并递增版本。

    Args: session, dashboard, state, entities, caller_id。
    """
    new_nodes, new_bindings, cloned_rules = entities
    record_snapshot(
        session,
        dashboard=dashboard,
        state=state,
        source_action="pre_edit",
        label="克隆节点前自动备份",
        created_by=caller_id,
    )
    for new_node in new_nodes:
        node_crud.add(session, new_node)
        await session.flush()
    for new_binding in new_bindings:
        binding_crud.add(session, new_binding)
    if new_bindings:
        await session.flush()
    if cloned_rules:
        chrome = deepcopy(dashboard.chrome_json or {})
        existing_rules = list(cast(list[Any], chrome.get("interactions") or []))
        chrome["interactions"] = [*existing_rules, *cloned_rules]
        dashboard.chrome_json = chrome
        if hasattr(dashboard, "_sa_instance_state"):
            flag_modified(dashboard, "chrome_json")
    bump_version(dashboard)
    await session.flush()
    return dashboard.row_version


async def _clone_nodes_or_subtree(
    session: AsyncSession,
    dashboard: Dashboard,
    state: DashboardState,
    payload: CloneNodesIn,
    caller_id: uuid.UUID | None,
) -> CloneNodesOut:
    """克隆指定节点或完整容器子树、绑定与闭合联动规则并可选落库。

    Args: session, dashboard, state, payload, caller_id。
    """
    nodes_by_id = {node.id: node for node in state.nodes}
    if (
        payload.target_parent_id is not None
        and payload.target_parent_id not in nodes_by_id
    ):
        raise _fail_clone(
            "target_parent_id", "unknown_parent_id", "目标父容器不在当前大屏内"
        )
    selected = _collect_subtree_nodes(
        payload.source_node_ids,
        nodes_by_id,
        state.nodes,
        is_include_descendants=payload.mode == "subtree",
    )
    new_ids = {node.id: uuid7() for node in selected}
    id_str_map = {str(old): str(new) for old, new in new_ids.items()}
    cloned_rules, external_refs = _partition_interactions(
        dashboard.chrome_json, id_str_map
    )
    mappings, new_nodes, new_bindings = _build_cloned_entities(
        dashboard, state, selected, new_ids, payload
    )
    saved_version = (
        None
        if payload.is_dry_run
        else await _persist_cloned_entities(
            session,
            dashboard,
            state,
            (new_nodes, new_bindings, cloned_rules),
            caller_id,
        )
    )
    return CloneNodesOut(
        dashboard_id=dashboard.id,
        mode=payload.mode,
        current_version=dashboard.row_version,
        saved_version=saved_version,
        is_dry_run=payload.is_dry_run,
        node_mappings=mappings,
        updated_target_ids=[],
        copied_style_keys=[],
        skipped_style_keys=[],
        cloned_interaction_count=len(cloned_rules),
        external_references=external_refs,
        warnings=(
            [f"存在 {len(external_refs)} 条跨组外部联动引用，未自动改写"]
            if external_refs
            else []
        ),
    )

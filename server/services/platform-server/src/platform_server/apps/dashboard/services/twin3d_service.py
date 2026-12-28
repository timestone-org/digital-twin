"""提供 3D 孪生实体的按需局部查询、编辑与绑定重排保护服务（DT-15）。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from copy import deepcopy
from typing import Any, cast

from pydantic import JsonValue
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from lib.errors import FieldError, NotFound, ValidationFailed
from platform_server.apps.dashboard.crud import binding_crud, node_crud
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas.twin3d_ops import (
    Twin3dBindingRowOut,
    Twin3dEntitySection,
    Twin3dEntitySummaryOut,
    Twin3dInspectIn,
    Twin3dInspectOut,
    Twin3dOpIn,
    Twin3dOpsIn,
    Twin3dOpsOut,
    Twin3dRemapOut,
    Twin3dSection,
)
from platform_server.apps.dashboard.services.binding_remap import (
    apply_db_binding_remap,
    plan_binding_remap,
    resolve_twin3d_binding_rows,
    snapshots_from_models,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    require_dashboard,
    require_version,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    load_state,
    record_snapshot,
)
from platform_server.apps.dashboard.services.twin3d_diagnostics import (
    collect_twin3d_issues,
)
from platform_server.apps.dashboard.services.validation import ValidationContext

_TWIN3D_MODULE_TYPE = "twin-view"  # 3D 孪生模块类型标识
_SINGLETON_SECTIONS = frozenset({"model", "viewpoints", "roam"})  # 单例配置节
_ENTITY_SECTIONS: tuple[Twin3dEntitySection, ...] = (  # 支持按 ID 读写的实体节
    "parts",
    "cameras",
    "anchors",
    "panels",
    "arrows",
    "flows",
    "variables",
    "animations",
)


def _section_id_key(section: Twin3dEntitySection) -> str:
    """返回指定 3D 实体节的主标识字段名。Args: section。"""
    if section == "variables":
        return "key"
    if section == "animations":
        return "clip"
    return "id"


def _validate_twin3d_node(node: DashboardNode | None) -> DashboardNode:
    """校验目标节点存在且为 3D 孪生视图模块。Args: node。"""
    if node is None:
        raise NotFound("目标大屏节点不存在")
    if node.module_type != _TWIN3D_MODULE_TYPE:
        raise ValidationFailed(
            "目标节点不是 3D 孪生视图模块（twin-view）",
            details=(
                FieldError(
                    field="node_id",
                    code="invalid_module_type",
                    message=f"当前节点模块类型为 {node.module_type}",
                ),
            ),
        )
    return node


def _read_twin_doc(node: DashboardNode) -> Mapping[str, Any]:
    """只读提取节点 config_json 中的 twin 子文档视图，不执行深拷贝或原地变更。

    Args: node。
    """
    raw_twin = (node.config_json or {}).get("twin")
    return (
        cast(Mapping[str, Any], raw_twin) if isinstance(raw_twin, dict) else {}
    )


def _mapping_field(source: Mapping[str, Any], key: str) -> Mapping[str, Any]:
    """只读读取映射中的嵌套字典字段，缺失或非字典时返回空映射。

    Args: source, key。
    """
    raw = source.get(key)
    return cast(Mapping[str, Any], raw) if isinstance(raw, dict) else {}


def _read_entity_list(
    twin: Mapping[str, Any], section: Twin3dEntitySection
) -> list[dict[str, Any]]:
    """只读提取指定 3D 实体节的条目列表，不修改原文档。

    Args: twin, section。
    """
    if section == "variables":
        items = _mapping_field(_mapping_field(twin, "model"), "effect").get(
            "variables"
        )
    elif section == "animations":
        items = _mapping_field(_mapping_field(twin, "model"), "animations").get(
            "controls"
        )
    else:
        items = twin.get(section)
    return cast(list[dict[str, Any]], items) if isinstance(items, list) else []


def _set_entity_list(
    twin: dict[str, Any],
    section: Twin3dEntitySection,
    items: list[dict[str, Any]],
) -> None:
    """将更新后的实体列表写回 twin 子文档对应节。Args: twin, section, items。"""
    if section == "variables":
        model = cast(dict[str, Any], twin.setdefault("model", {}))
        effect = cast(dict[str, Any], model.setdefault("effect", {}))
        effect["variables"] = items
        return
    if section == "animations":
        model = cast(dict[str, Any], twin.setdefault("model", {}))
        animations = cast(dict[str, Any], model.setdefault("animations", {}))
        animations["controls"] = items
        return
    twin[section] = items


def _singleton_value(
    twin: Mapping[str, Any], section: Twin3dSection
) -> dict[str, Any]:
    """读取 3D 单例配置节的值。Args: twin, section。"""
    key = "roamTour" if section == "roam" else section
    raw = twin.get(key)
    return cast(dict[str, Any], raw) if isinstance(raw, dict) else {}


def _folder_map(
    twin: Mapping[str, Any], section: Twin3dEntitySection
) -> dict[str, str]:
    """构建实体标识到所属大纲文件夹标识的映射。Args: twin, section。"""
    raw_folders = twin.get("folders")
    if not isinstance(raw_folders, list):
        return {}
    mapping: dict[str, str] = {}
    for raw_folder in cast(list[object], raw_folders):
        if not isinstance(raw_folder, dict):
            continue
        folder = cast(dict[str, Any], raw_folder)
        if folder.get("kind") != section:
            continue
        fid = str(folder.get("id") or "")
        item_ids = folder.get("itemIds")
        if fid and isinstance(item_ids, list):
            for raw_id in cast(list[object], item_ids):
                mapping[str(raw_id)] = fid
    return mapping


def _binding_rows_out(twin: Mapping[str, Any]) -> list[Twin3dBindingRowOut]:
    """将 3D 受管数组绑定行转换为响应结构。Args: twin。"""
    table = resolve_twin3d_binding_rows(twin)
    return [
        Twin3dBindingRowOut(
            slot_key=row.slot_key,
            index=row.index,
            field_key=f"{row.slot_key}[{row.index}].{row.sub_slots[0]}",
            entity_id=row.entity_id,
            label=row.label,
        )
        for row in table.rows
    ]


def _section_counts(twin: Mapping[str, Any]) -> dict[str, int]:
    """统计 3D 孪生各实体节的当前条目数。Args: twin。"""
    return {
        section: len(_read_entity_list(twin, section))
        for section in _ENTITY_SECTIONS
    }


def _list_entities_for_section(
    twin: Mapping[str, Any],
    section: Twin3dEntitySection,
    folder_id: str | None,
) -> list[Twin3dEntitySummaryOut]:
    """按实体节与可选文件夹筛选返回实体摘要列表。

    Args: twin, section, folder_id。
    """
    id_key = _section_id_key(section)
    folders = _folder_map(twin, section)
    summaries: list[Twin3dEntitySummaryOut] = []
    for item in _read_entity_list(twin, section):
        eid = str(item.get(id_key) or "")
        item_folder = folders.get(eid)
        if folder_id is not None and item_folder != folder_id:
            continue
        name = str(
            item.get("name")
            or item.get("label")
            or item.get("labelText")
            or eid
        )
        summaries.append(
            Twin3dEntitySummaryOut(
                section=section,
                entity_id=eid,
                name=name,
                folder_id=item_folder,
            )
        )
    return summaries


async def inspect_twin3d(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: Twin3dInspectIn,
) -> Twin3dInspectOut:
    """按配置节或实体 ID 只读查询 3D 孪生配置、绑定槽与语义诊断。

    Args: session, dashboard_id, payload。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    node = _validate_twin3d_node(
        await node_crud.get_in_dashboard(session, dashboard.id, payload.node_id)
    )
    twin = _read_twin_doc(node)
    counts = _section_counts(twin)
    entities: list[Twin3dEntitySummaryOut] = []
    detail: JsonValue | None = None
    if payload.section is None:
        for sec in _ENTITY_SECTIONS:
            entities.extend(
                _list_entities_for_section(twin, sec, payload.folder_id)
            )
    elif payload.section in _SINGLETON_SECTIONS:
        if payload.entity_id is not None:
            raise ValidationFailed(
                f"{payload.section} 是单例节，不接受 entity_id",
                details=(
                    FieldError(
                        field="entity_id",
                        code="invalid_field",
                        message="单例配置节不支持按实体 ID 读取",
                    ),
                ),
            )
        detail = cast(JsonValue, _singleton_value(twin, payload.section))
    else:
        sec = cast(Twin3dEntitySection, payload.section)
        entities = _list_entities_for_section(twin, sec, payload.folder_id)
        if payload.entity_id is not None:
            id_key = _section_id_key(sec)
            hit = next(
                (
                    item
                    for item in _read_entity_list(twin, sec)
                    if str(item.get(id_key) or "") == payload.entity_id
                ),
                None,
            )
            if hit is None:
                raise NotFound(f"在 {sec} 中找不到实体 {payload.entity_id}")
            detail = cast(JsonValue, hit)
    issues = (
        collect_twin3d_issues(twin) if payload.should_include_issues else []
    )
    rows = (
        _binding_rows_out(twin) if payload.should_include_binding_rows else []
    )
    return Twin3dInspectOut(
        dashboard_id=dashboard.id,
        node_id=node.id,
        base_version=dashboard.row_version,
        section=payload.section,
        entity_id=payload.entity_id,
        section_counts=counts,
        entities=entities,
        detail=detail,
        issues=issues,
        binding_rows=rows,
    )


def _apply_single_op(
    twin: dict[str, Any], op: Twin3dOpIn, op_index: int
) -> None:
    """将单条 3D 实体局部修改指令应用到 twin 副本。

    Args: twin, op, op_index。
    """
    if op.action == "patch_singleton":
        if op.section not in _SINGLETON_SECTIONS:
            raise ValidationFailed(
                "patch_singleton 仅支持 model / viewpoints / roam",
                details=(
                    FieldError(
                        field=f"ops[{op_index}].section",
                        code="invalid_section",
                        message=f"不支持对实体节 {op.section} 执行单例补丁",
                    ),
                ),
            )
        key = "roamTour" if op.section == "roam" else op.section
        current = twin.get(key)
        target = (
            cast(dict[str, Any], current) if isinstance(current, dict) else {}
        )
        _deep_merge(target, op.payload)
        twin[key] = target
        return
    if op.section in _SINGLETON_SECTIONS:
        raise ValidationFailed(
            f"{op.section} 为单例节，请使用 patch_singleton",
            details=(
                FieldError(
                    field=f"ops[{op_index}].action",
                    code="invalid_action",
                    message="单例配置节仅支持 patch_singleton",
                ),
            ),
        )
    sec = cast(Twin3dEntitySection, op.section)
    _apply_entity_op(twin, sec, op, op_index)


def _apply_entity_op(
    twin: dict[str, Any],
    section: Twin3dEntitySection,
    op: Twin3dOpIn,
    op_index: int,
) -> None:
    """在指定 3D 实体列表上执行新增、修改、删除或重排。

    Args: twin, section, op, op_index。
    """
    items = list(_read_entity_list(twin, section))
    id_key = _section_id_key(section)
    if op.action == "add_entity":
        entry = deepcopy(dict(op.payload))
        eid = str(entry.get(id_key) or op.entity_id or "").strip()
        if not eid:
            raise ValidationFailed(
                f"add_entity 需要提供实体标识 {id_key}",
                details=(
                    FieldError(
                        field=f"ops[{op_index}].payload.{id_key}",
                        code="missing_id",
                        message="新增 3D 实体必须提供稳定标识",
                    ),
                ),
            )
        entry[id_key] = eid
        if any(str(item.get(id_key) or "") == eid for item in items):
            raise ValidationFailed(
                f"{section} 中已存在标识 {eid}",
                details=(
                    FieldError(
                        field=f"ops[{op_index}].entity_id",
                        code="duplicate_id",
                        message=f"标识 {eid} 已存在",
                    ),
                ),
            )
        items.append(entry)
    elif op.action == "update_entity":
        eid = op.entity_id or str(op.payload.get(id_key) or "")
        target = next(
            (item for item in items if str(item.get(id_key) or "") == eid),
            None,
        )
        if target is None:
            raise NotFound(f"在 {section} 中找不到实体 {eid}")
        _deep_merge(target, op.payload)
        target[id_key] = eid
    elif op.action == "delete_entity":
        eid = op.entity_id or ""
        remaining = [
            item for item in items if str(item.get(id_key) or "") != eid
        ]
        if len(remaining) == len(items):
            raise NotFound(f"在 {section} 中找不到实体 {eid}")
        items = remaining
    else:
        items = _reorder_entities(items, id_key, op.ordered_ids or [], op_index)
    _set_entity_list(twin, section, items)


def _reorder_entities(
    items: list[dict[str, Any]],
    id_key: str,
    ordered_ids: Sequence[str],
    op_index: int,
) -> list[dict[str, Any]]:
    """按给定完整标识序列重排 3D 实体列表。

    Args: items, id_key, ordered_ids, op_index。
    """
    by_id = {str(item.get(id_key) or ""): item for item in items}
    if len(ordered_ids) != len(items) or set(ordered_ids) != set(by_id):
        raise ValidationFailed(
            "ordered_ids 必须恰好包含该节全部现有实体标识",
            details=(
                FieldError(
                    field=f"ops[{op_index}].ordered_ids",
                    code="invalid_reorder",
                    message="重排列表与现有实体集合不一致",
                ),
            ),
        )
    return [by_id[eid] for eid in ordered_ids]


def _deep_merge(target: dict[str, Any], patch: Mapping[str, Any]) -> None:
    """将补丁字典递归合并到目标字典中。Args: target, patch。"""
    for key, patch_value in patch.items():
        if isinstance(patch_value, dict) and isinstance(target.get(key), dict):
            _deep_merge(
                cast(dict[str, Any], target[key]),
                cast(Mapping[str, Any], patch_value),
            )
        else:
            target[key] = deepcopy(cast(object, patch_value))


def _present_ops_out(
    dashboard_id: uuid.UUID,
    node_id: uuid.UUID,
    *,
    current_version: int,
    saved_version: int | None,
    applied_op_count: int,
    remaps_out: list[Twin3dRemapOut],
    next_twin: Mapping[str, Any],
) -> Twin3dOpsOut:
    """组装 3D 实体局部修改响应，附带最新语义诊断与绑定槽清单。

    Args: dashboard_id, node_id, current_version, saved_version,
        applied_op_count, remaps_out, next_twin。
    """
    issues = collect_twin3d_issues(next_twin)
    warnings = [f"存在 {len(issues)} 项 3D 配置语义诊断问题"] if issues else []
    return Twin3dOpsOut(
        dashboard_id=dashboard_id,
        node_id=node_id,
        current_version=current_version,
        saved_version=saved_version,
        is_dry_run=saved_version is None,
        applied_op_count=applied_op_count,
        binding_remaps=remaps_out,
        issues=issues,
        binding_rows=_binding_rows_out(next_twin),
        warnings=warnings,
    )


async def _load_twin3d_ops_target(
    session: AsyncSession,
    dashboard_id: uuid.UUID,
    payload: Twin3dOpsIn,
) -> tuple[
    Dashboard, DashboardState | None, DashboardNode, list[DashboardBinding]
]:
    """按预演或落库模式加载 3D 局部编辑所需的大屏、目标节点与绑定。

    Args: session, dashboard_id, payload。
    """
    if payload.is_dry_run:
        dashboard = await require_dashboard(session, dashboard_id)
        require_version(dashboard, payload.expected_version)
        node = _validate_twin3d_node(
            await node_crud.get_in_dashboard(
                session, dashboard.id, payload.node_id
            )
        )
        node_bindings = await binding_crud.list_by_nodes(session, [node.id])
        return dashboard, None, node, node_bindings
    dashboard = await locked_dashboard(session, dashboard_id)
    require_version(dashboard, payload.expected_version)
    state = await load_state(session, dashboard.id)
    node = _validate_twin3d_node(
        next((item for item in state.nodes if item.id == payload.node_id), None)
    )
    return dashboard, state, node, state.bindings_of(node.id)


async def apply_twin3d_ops(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: Twin3dOpsIn,
    context: ValidationContext,
    caller_id: uuid.UUID | None,
) -> Twin3dOpsOut:
    """执行 3D 实体局部修改，自动核验并迁移 9 类受管绑定并输出语义诊断。

    Args: session, dashboard_id, payload, context, caller_id。
    """
    del context
    dashboard, state, node, node_bindings = await _load_twin3d_ops_target(
        session, dashboard_id, payload
    )
    before_config = node.config_json or {}
    after_config = deepcopy(before_config)
    raw_twin = after_config.get("twin")
    next_twin: dict[str, Any] = (
        cast(dict[str, Any], raw_twin) if isinstance(raw_twin, dict) else {}
    )
    after_config["twin"] = next_twin
    for op_index, op in enumerate(payload.ops):
        _apply_single_op(next_twin, op, op_index)
    remap_plan = plan_binding_remap(
        _TWIN3D_MODULE_TYPE,
        before_config,
        after_config,
        snapshots_from_models(node_bindings),
    )
    remaps_out = [
        Twin3dRemapOut(
            binding_id=move.binding_id,
            kind=move.kind,
            before_field_key=move.before_field_key,
            after_field_key=move.after_field_key,
            entity_id=move.entity_id,
            label=move.label,
        )
        for move in remap_plan.moves
    ]
    if state is None:
        return _present_ops_out(
            dashboard.id,
            node.id,
            current_version=dashboard.row_version,
            saved_version=None,
            applied_op_count=len(payload.ops),
            remaps_out=remaps_out,
            next_twin=next_twin,
        )
    record_snapshot(
        session,
        dashboard=dashboard,
        state=state,
        source_action="pre_edit",
        label=f"3D 局部编辑前 v{dashboard.row_version}",
        created_by=caller_id,
    )
    node.config_json = after_config
    flag_modified(node, "config_json")
    await apply_db_binding_remap(session, node_bindings, remap_plan)
    bump_version(dashboard)
    await session.flush()
    return _present_ops_out(
        dashboard.id,
        node.id,
        current_version=dashboard.row_version,
        saved_version=dashboard.row_version,
        applied_op_count=len(payload.ops),
        remaps_out=remaps_out,
        next_twin=next_twin,
    )

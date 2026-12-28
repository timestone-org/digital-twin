"""提供 2D 可复用样式的复制、导出与冲突感知导入服务（DT-09）。"""

from __future__ import annotations

import uuid
from copy import deepcopy
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from lib.errors import FieldError, ValidationFailed
from platform_server.apps.dashboard.crud import node_crud
from platform_server.apps.dashboard.models import Dashboard, DashboardNode
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dStyleConflictOut,
    Twin2dStyleManageIn,
    Twin2dStyleManageOut,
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


def _fail_style(field: str, code: str, message: str) -> ValidationFailed:
    """构造带字段定位的 2D 样式治理校验异常。Args: field, code, message。"""
    return ValidationFailed(
        "2D 样式管理参数不合法",
        details=(FieldError(field=field, code=code, message=message),),
    )


def _dict_items(raw: object) -> list[dict[str, Any]]:
    """提取列表中的全部字典元素。Args: raw。"""
    if not isinstance(raw, list):
        return []
    return [
        cast(dict[str, Any], item)
        for item in cast(list[object], raw)
        if isinstance(item, dict)
    ]


def _validate_twin2d_node(
    node: DashboardNode | None,
) -> tuple[DashboardNode, dict[str, Any]]:
    """校验目标 2D 孪生节点并返回其配置深拷贝。Args: node。"""
    if node is None:
        raise _fail_style(
            "node_id", "unknown_node_id", "目标节点不在当前大屏内"
        )
    if node.module_type != "twin-2d-view":
        raise _fail_style(
            "node_id", "unsupported_module", "仅 twin-2d-view 节点支持样式治理"
        )
    config = deepcopy(node.config_json or {})
    if not isinstance(config.get("twin2d"), dict):
        raise _fail_style("node_id", "missing_twin2d", "节点缺少 twin2d 配置")
    return node, config


async def _load_style_target(
    session: AsyncSession,
    dashboard_id: uuid.UUID,
    payload: Twin2dStyleManageIn,
) -> tuple[Dashboard, DashboardState | None, DashboardNode, dict[str, Any]]:
    """按只读或落库模式加载 2D 样式管理所需的大屏与目标节点配置。

    Args: session, dashboard_id, payload。
    """
    is_read_only = payload.action == "export" or payload.is_dry_run
    if is_read_only:
        dashboard = await require_dashboard(session, dashboard_id)
        raw_node = await node_crud.get_in_dashboard(
            session, dashboard.id, payload.node_id
        )
        node, next_config = _validate_twin2d_node(raw_node)
        return dashboard, None, node, next_config
    dashboard = await locked_dashboard(session, dashboard_id)
    if payload.expected_version is not None:
        require_version(dashboard, payload.expected_version)
    state = await load_state(session, dashboard.id)
    raw_node = next(
        (item for item in state.nodes if item.id == payload.node_id), None
    )
    node, next_config = _validate_twin2d_node(raw_node)
    return dashboard, state, node, next_config


def _unique_style_value(base: str, existing: set[str]) -> str:
    """为冲突样式标识或名称生成不重复的递增后缀。Args: base, existing。"""
    suffix = 2
    while f"{base}_{suffix}" in existing:
        suffix += 1
    result = f"{base}_{suffix}"
    existing.add(result)
    return result


def _resolve_style_conflict(
    styles: list[dict[str, Any]],
    incoming: dict[str, Any],
    meta: tuple[str, str, str, str],
    registries: tuple[set[str], dict[str, str]],
    policy: str,
) -> Twin2dStyleConflictOut:
    """按既定策略处理单条样式标识或名称冲突。

    Args: styles, incoming, meta, registries, policy。
    """
    style_id, style_name, kind, existing_ref = meta
    existing_ids, existing_names = registries
    conflict_kind = cast(Any, kind)
    if policy == "error":
        return Twin2dStyleConflictOut(
            incoming_id=style_id,
            incoming_name=style_name,
            conflict_kind=conflict_kind,
            existing_style_id=existing_ref,
            resolution="error",
            message=f"样式冲突（{kind}）：{style_id} / {style_name}",
        )
    if policy == "skip":
        return Twin2dStyleConflictOut(
            incoming_id=style_id,
            incoming_name=style_name,
            conflict_kind=conflict_kind,
            existing_style_id=existing_ref,
            resolution="skipped",
            message="按 skip 策略跳过冲突样式",
        )
    if policy == "rename":
        next_id = (
            _unique_style_value(style_id, existing_ids)
            if style_id in existing_ids
            else style_id
        )
        existing_ids.add(next_id)
        name_set = set(existing_names)
        next_name = (
            _unique_style_value(style_name, name_set)
            if style_name in existing_names
            else style_name
        )
        existing_names[next_name] = next_id
        incoming["id"] = next_id
        incoming["name"] = next_name
        styles.append(incoming)
        return Twin2dStyleConflictOut(
            incoming_id=style_id,
            incoming_name=style_name,
            conflict_kind=conflict_kind,
            existing_style_id=existing_ref,
            resolution="renamed",
            resolved_id=next_id,
            resolved_name=next_name,
            message=f"已自动重命名为 {next_id}（{next_name}）",
        )
    for index, existing in enumerate(styles):
        if existing.get("id") == existing_ref:
            incoming["id"] = existing_ref
            styles[index] = incoming
            break
    existing_names[style_name] = existing_ref
    return Twin2dStyleConflictOut(
        incoming_id=style_id,
        incoming_name=style_name,
        conflict_kind=conflict_kind,
        existing_style_id=existing_ref,
        resolution="overwritten",
        resolved_id=existing_ref,
        resolved_name=style_name,
        message=f"已覆盖现有样式 {existing_ref}",
    )


def _handle_style_import(
    styles: list[dict[str, Any]],
    payload: Twin2dStyleManageIn,
) -> tuple[list[str], list[Twin2dStyleConflictOut]]:
    """按冲突策略执行 2D 样式批量导入并返回新增或更新的样式标识与冲突明细。

    Args: styles, payload。
    """
    existing_ids = {str(item.get("id") or "") for item in styles}
    existing_names = {
        str(item.get("name") or ""): str(item.get("id") or "")
        for item in styles
        if item.get("name")
    }
    affected: list[str] = []
    conflicts: list[Twin2dStyleConflictOut] = []
    for raw_style in payload.styles:
        incoming = deepcopy(raw_style)
        style_id = str(incoming.get("id") or "").strip()
        style_name = str(incoming.get("name") or style_id).strip()
        if not style_id:
            raise _fail_style("styles", "missing_style_id", "导入样式缺少 id")
        is_id_conflict = style_id in existing_ids
        is_name_conflict = (
            style_name in existing_names
            and existing_names[style_name] != style_id
        )
        if not is_id_conflict and not is_name_conflict:
            styles.append(incoming)
            existing_ids.add(style_id)
            existing_names[style_name] = style_id
            affected.append(style_id)
            continue
        kind = "id_conflict" if is_id_conflict else "name_conflict"
        existing_ref = (
            style_id if is_id_conflict else existing_names[style_name]
        )
        resolution = _resolve_style_conflict(
            styles,
            incoming,
            (style_id, style_name, kind, existing_ref),
            (existing_ids, existing_names),
            payload.conflict_policy,
        )
        conflicts.append(resolution)
        if resolution.resolved_id is not None:
            affected.append(resolution.resolved_id)
    return affected, conflicts


def _apply_style_write_action(
    scene: dict[str, Any],
    styles: list[dict[str, Any]],
    payload: Twin2dStyleManageIn,
) -> tuple[list[str], list[str], list[Twin2dStyleConflictOut]]:
    """执行 clone 或 import 样式修改并按需将指定设备切换至克隆样式。

    Args: scene, styles, payload。
    """
    if payload.action == "import":
        affected, conflicts = _handle_style_import(styles, payload)
        return affected, [], conflicts
    source = next(
        (item for item in styles if item.get("id") == payload.source_style_id),
        None,
    )
    if source is None:
        raise _fail_style(
            "source_style_id",
            "unknown_style_id",
            f"找不到源样式：{payload.source_style_id}",
        )
    cloned = deepcopy(source)
    cloned["id"] = str(payload.new_style_id)
    cloned["name"] = payload.new_style_name or f"{source.get('name', '')} 副本"
    clone_payload = Twin2dStyleManageIn(
        node_id=payload.node_id,
        action="import",
        styles=[cloned],
        conflict_policy=payload.conflict_policy,
        dry_run=True,
    )
    affected, conflicts = _handle_style_import(styles, clone_payload)
    reassigned: list[str] = []
    target_style_id = affected[0] if affected else None
    if target_style_id and payload.assign_to_entity_ids:
        wanted = set(payload.assign_to_entity_ids)
        for entity in _dict_items(scene.get("nodes")):
            entity_id = str(entity.get("id") or "")
            if entity_id in wanted:
                entity["styleId"] = target_style_id
                reassigned.append(entity_id)
    return affected, reassigned, conflicts


async def _persist_style_changes(
    session: AsyncSession,
    dashboard: Dashboard,
    state: DashboardState,
    node: DashboardNode,
    next_config: dict[str, Any],
    caller_id: uuid.UUID | None,
) -> int:
    """持久化 2D 样式变更，留存自动备份快照并递增版本号。

    Args: session, dashboard, state, node, next_config, caller_id。
    """
    record_snapshot(
        session,
        dashboard=dashboard,
        state=state,
        source_action="pre_edit",
        label="2D 样式变更前自动备份",
        created_by=caller_id,
    )
    node.config_json = next_config
    if hasattr(node, "_sa_instance_state"):
        flag_modified(node, "config_json")
    bump_version(dashboard)
    await session.flush()
    return dashboard.row_version


def _export_styles_response(
    dashboard: Dashboard,
    node: DashboardNode,
    styles: list[dict[str, Any]],
    wanted_ids: list[str],
) -> Twin2dStyleManageOut:
    """构造 2D 样式导出响应载荷。Args: dashboard, node, styles, wanted_ids。"""
    wanted = set(wanted_ids)
    exported = [
        deepcopy(item)
        for item in styles
        if not wanted or str(item.get("id") or "") in wanted
    ]
    return Twin2dStyleManageOut(
        dashboard_id=dashboard.id,
        node_id=node.id,
        action="export",
        current_version=dashboard.row_version,
        saved_version=None,
        is_dry_run=True,
        affected_style_ids=[str(item.get("id") or "") for item in exported],
        reassigned_entity_ids=[],
        conflicts=[],
        exported_bundle={"format_version": 1, "styles": exported},
        warnings=[],
    )


async def manage_twin2d_styles(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: Twin2dStyleManageIn,
    caller_id: uuid.UUID | None,
) -> Twin2dStyleManageOut:
    """执行 2D 样式复制、导出与冲突检测导入，并支持按设备重新绑定样式。

    Args: session, dashboard_id, payload, caller_id。
    """
    dashboard, state, node, next_config = await _load_style_target(
        session, dashboard_id, payload
    )
    scene = cast(dict[str, Any], next_config["twin2d"])
    styles = _dict_items(scene.get("styles"))
    scene["styles"] = styles
    if payload.action == "export":
        return _export_styles_response(
            dashboard, node, styles, payload.style_ids
        )
    affected, reassigned, conflicts = _apply_style_write_action(
        scene, styles, payload
    )
    blocking = [item for item in conflicts if item.resolution == "error"]
    if blocking and not payload.is_dry_run:
        raise ValidationFailed(
            "2D 样式存在标识或名称冲突，未写入",
            details=tuple(
                FieldError(
                    field=item.incoming_id,
                    code=item.conflict_kind,
                    message=item.message,
                )
                for item in blocking
            ),
        )
    saved_version: int | None = None
    if state is not None:
        saved_version = (
            await _persist_style_changes(
                session, dashboard, state, node, next_config, caller_id
            )
            if (affected or reassigned)
            else dashboard.row_version
        )
    return Twin2dStyleManageOut(
        dashboard_id=dashboard.id,
        node_id=node.id,
        action=payload.action,
        current_version=dashboard.row_version,
        saved_version=saved_version,
        is_dry_run=payload.is_dry_run,
        affected_style_ids=affected,
        reassigned_entity_ids=reassigned,
        conflicts=conflicts,
        exported_bundle=None,
        warnings=[item.message for item in conflicts],
    )

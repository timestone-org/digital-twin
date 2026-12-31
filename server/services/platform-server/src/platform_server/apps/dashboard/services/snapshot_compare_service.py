"""提供复用 DT-04 快照的历史版本语义差异对比服务（DT-16）。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import NotFound
from platform_server.apps.dashboard.crud.snapshot import snapshot_crud
from platform_server.apps.dashboard.models import Dashboard
from platform_server.apps.dashboard.schemas.p2_runtime import (
    SnapshotBindingDiffOut,
    SnapshotCompareIn,
    SnapshotCompareOut,
    SnapshotInteractionDiffOut,
    SnapshotNodeDiffOut,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    require_dashboard,
)
from platform_server.apps.dashboard.services.state import (
    build_snapshot_document,
    load_state,
)

_METADATA_KEYS = (
    "name",
    "description",
    "design_width",
    "design_height",
)  # 元数据对比键
_GEOMETRY_KEYS = (
    "x_px",
    "y_px",
    "width_px",
    "height_px",
    "z_index",
)  # 节点几何对比键
_NODE_ATTR_KEYS = (
    "parent_id",
    "client_key",
    "module_type",
    "is_visible",
)  # 节点属性键
_BINDING_KEYS = (  # 绑定详情对比键
    "source_kind",
    "node_key",
    "static_value_json",
    "compute_json",
    "detail_json",
    "transform_json",
)


@dataclass(frozen=True)
class _ResolvedDoc:
    """封装解析后的待对比文档及其版本、标签与可恢复标识。"""

    label: str
    version: int
    is_restorable: bool
    document: dict[str, Any]


async def _resolve_version_doc(
    session: AsyncSession,
    *,
    dashboard: Dashboard,
    snapshot_id: uuid.UUID | None,
) -> _ResolvedDoc:
    """加载指定快照或当前已保存大屏文档用于版本对比。

    Args: session, dashboard, snapshot_id。
    """
    if snapshot_id is None:
        state = await load_state(session, dashboard.id)
        return _ResolvedDoc(
            label=f"current (v{dashboard.row_version})",
            version=dashboard.row_version,
            is_restorable=True,
            document=build_snapshot_document(dashboard, state),
        )
    row = await snapshot_crud.get(
        session, dashboard_id=dashboard.id, snapshot_id=snapshot_id
    )
    if row is None:
        raise NotFound(f"大屏快照 {snapshot_id} 不存在")
    return _ResolvedDoc(
        label=row.label or f"snapshot v{row.row_version}",
        version=row.row_version,
        is_restorable=bool(row.document_json),
        document=dict(row.document_json),
    )


def _dict_changed_keys(
    before: Mapping[str, Any], after: Mapping[str, Any]
) -> list[str]:
    """返回两个字典中发生增删改的顶层键有序列表。Args: before, after。"""
    return sorted(
        key
        for key in set(before) | set(after)
        if before.get(key) != after.get(key)
    )


def _config_changed_paths(
    before: Mapping[str, Any], after: Mapping[str, Any], prefix: str = ""
) -> list[str]:
    """递归收集节点配置中发生变化的点分路径列表。

    Args: before, after, prefix。
    """
    paths: list[str] = []
    for key in sorted(set(before) | set(after)):
        full = f"{prefix}.{key}" if prefix else key
        left = before.get(key)
        right = after.get(key)
        if left == right:
            continue
        if isinstance(left, dict) and isinstance(right, dict):
            paths.extend(
                _config_changed_paths(
                    cast(Mapping[str, Any], left),
                    cast(Mapping[str, Any], right),
                    full,
                )
            )
        else:
            paths.append(full)
    return paths


def _geometry_of(node: Mapping[str, Any]) -> dict[str, int]:
    """提取节点的五维几何整数字典。Args: node。"""
    return {key: int(node.get(key) or 0) for key in _GEOMETRY_KEYS}


def _binding_target(binding: Mapping[str, Any]) -> str | None:
    """提取绑定记录的可读目标标识。Args: binding。"""
    if binding.get("node_key"):
        return str(binding["node_key"])
    detail = binding.get("detail_json")
    if isinstance(detail, dict):
        typed = cast(dict[str, Any], detail)
        if typed.get("dataset_key"):
            return str(typed["dataset_key"])
        if typed.get("node_key"):
            return str(typed["node_key"])
    if binding.get("source_kind") == "static":
        return repr(binding.get("static_value_json"))
    return None


def _diff_nodes_and_bindings(
    base_doc: Mapping[str, Any], target_doc: Mapping[str, Any]
) -> tuple[list[SnapshotNodeDiffOut], list[SnapshotBindingDiffOut]]:
    """按稳定节点 ID 与 `(node_id, field_key)` 对比两版节点与绑定差异。

    Args: base_doc, target_doc。
    """
    base_nodes = {
        str(node["id"]): node
        for node in cast(list[dict[str, Any]], base_doc.get("nodes") or [])
    }
    target_nodes = {
        str(node["id"]): node
        for node in cast(list[dict[str, Any]], target_doc.get("nodes") or [])
    }
    node_diffs: list[SnapshotNodeDiffOut] = []
    binding_diffs: list[SnapshotBindingDiffOut] = []
    for node_id in sorted(set(base_nodes) | set(target_nodes)):
        before = base_nodes.get(node_id)
        after = target_nodes.get(node_id)
        if before is None and after is not None:
            node_diffs.append(
                SnapshotNodeDiffOut(
                    node_id=node_id,
                    client_key=cast(str | None, after.get("client_key")),
                    module_type=str(after.get("module_type") or ""),
                    change_kind="added",
                    after_geometry=_geometry_of(after),
                )
            )
            _append_binding_diffs(
                node_id, [], after.get("bindings"), binding_diffs
            )
        elif after is None and before is not None:
            node_diffs.append(
                SnapshotNodeDiffOut(
                    node_id=node_id,
                    client_key=cast(str | None, before.get("client_key")),
                    module_type=str(before.get("module_type") or ""),
                    change_kind="removed",
                    before_geometry=_geometry_of(before),
                )
            )
            _append_binding_diffs(
                node_id, before.get("bindings"), [], binding_diffs
            )
        elif before is not None and after is not None:
            _diff_single_node(node_id, before, after, node_diffs)
            _append_binding_diffs(
                node_id,
                before.get("bindings"),
                after.get("bindings"),
                binding_diffs,
            )
    return node_diffs, binding_diffs


def _diff_single_node(
    node_id: str,
    before: Mapping[str, Any],
    after: Mapping[str, Any],
    node_diffs: list[SnapshotNodeDiffOut],
) -> None:
    """对比同一个节点在两版间的属性、几何与配置差异。

    Args: node_id, before, after, node_diffs。
    """
    changed_fields = [
        key
        for key in (*_NODE_ATTR_KEYS, *_GEOMETRY_KEYS)
        if before.get(key) != after.get(key)
    ]
    before_config = cast(dict[str, Any], before.get("config_json") or {})
    after_config = cast(dict[str, Any], after.get("config_json") or {})
    config_paths = _config_changed_paths(before_config, after_config)
    if config_paths:
        changed_fields.append("config_json")
    if changed_fields:
        node_diffs.append(
            SnapshotNodeDiffOut(
                node_id=node_id,
                client_key=cast(str | None, after.get("client_key")),
                module_type=str(after.get("module_type") or ""),
                change_kind="modified",
                changed_fields=changed_fields,
                changed_config_paths=config_paths,
                before_geometry=_geometry_of(before),
                after_geometry=_geometry_of(after),
            )
        )


def _append_binding_diffs(
    node_id: str,
    raw_before: object,
    raw_after: object,
    binding_diffs: list[SnapshotBindingDiffOut],
) -> None:
    """对比同一节点下按 field_key 对齐的绑定差异。

    Args: node_id, raw_before, raw_after, binding_diffs。
    """
    before_map = {
        str(item["field_key"]): item
        for item in (
            cast(list[dict[str, Any]], raw_before)
            if isinstance(raw_before, list)
            else []
        )
    }
    after_map = {
        str(item["field_key"]): item
        for item in (
            cast(list[dict[str, Any]], raw_after)
            if isinstance(raw_after, list)
            else []
        )
    }
    for fkey in sorted(set(before_map) | set(after_map)):
        left = before_map.get(fkey)
        right = after_map.get(fkey)
        if left is None and right is not None:
            binding_diffs.append(
                SnapshotBindingDiffOut(
                    node_id=node_id,
                    field_key=fkey,
                    change_kind="added",
                    after_source_kind=str(right.get("source_kind") or ""),
                    after_target=_binding_target(right),
                )
            )
        elif right is None and left is not None:
            binding_diffs.append(
                SnapshotBindingDiffOut(
                    node_id=node_id,
                    field_key=fkey,
                    change_kind="removed",
                    before_source_kind=str(left.get("source_kind") or ""),
                    before_target=_binding_target(left),
                )
            )
        elif left is not None and right is not None:
            changed = [
                key for key in _BINDING_KEYS if left.get(key) != right.get(key)
            ]
            if changed:
                binding_diffs.append(
                    SnapshotBindingDiffOut(
                        node_id=node_id,
                        field_key=fkey,
                        change_kind="modified",
                        before_source_kind=str(left.get("source_kind") or ""),
                        after_source_kind=str(right.get("source_kind") or ""),
                        before_target=_binding_target(left),
                        after_target=_binding_target(right),
                        changed_fields=changed,
                    )
                )


def _diff_interactions(
    base_chrome: Mapping[str, Any], target_chrome: Mapping[str, Any]
) -> list[SnapshotInteractionDiffOut]:
    """按规则稳定标识对比两版 chrome_json 中的联动规则差异。

    Args: base_chrome, target_chrome。
    """
    before_rules = _index_rules(base_chrome.get("interactions"))
    after_rules = _index_rules(target_chrome.get("interactions"))
    diffs: list[SnapshotInteractionDiffOut] = []
    for rid in sorted(set(before_rules) | set(after_rules)):
        left = before_rules.get(rid)
        right = after_rules.get(rid)
        if left is None and right is not None:
            diffs.append(
                SnapshotInteractionDiffOut(
                    rule_id=rid,
                    change_kind="added",
                    after_action_type=_action_type(right),
                )
            )
        elif right is None and left is not None:
            diffs.append(
                SnapshotInteractionDiffOut(
                    rule_id=rid,
                    change_kind="removed",
                    before_action_type=_action_type(left),
                )
            )
        elif left != right and left is not None and right is not None:
            diffs.append(
                SnapshotInteractionDiffOut(
                    rule_id=rid,
                    change_kind="modified",
                    before_action_type=_action_type(left),
                    after_action_type=_action_type(right),
                )
            )
    return diffs


def _index_rules(raw: object) -> dict[str, dict[str, Any]]:
    """将联动规则列表按稳定 id 建立索引。Args: raw。"""
    if not isinstance(raw, list):
        return {}
    indexed: dict[str, dict[str, Any]] = {}
    for index, item in enumerate(cast(list[object], raw)):
        if not isinstance(item, dict):
            continue
        typed = cast(dict[str, Any], item)
        rid = str(typed.get("id") or f"index:{index}")
        indexed[rid] = typed
    return indexed


def _action_type(rule: Mapping[str, Any]) -> str | None:
    """提取联动规则的动作类型名。Args: rule。"""
    raw_action = rule.get("action")
    if isinstance(raw_action, dict):
        action_type = cast(dict[str, Any], raw_action).get("type")
        return str(action_type) if action_type is not None else None
    return None


async def compare_snapshots(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: SnapshotCompareIn,
) -> SnapshotCompareOut:
    """按稳定标识语义对比任意两版快照或快照与当前版本的差异。

    Args: session, dashboard_id, payload。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    base = await _resolve_version_doc(
        session,
        dashboard=dashboard,
        snapshot_id=payload.base_snapshot_id,
    )
    target = (
        base
        if payload.target_snapshot_id == payload.base_snapshot_id
        else await _resolve_version_doc(
            session,
            dashboard=dashboard,
            snapshot_id=payload.target_snapshot_id,
        )
    )
    metadata_changed = [
        key
        for key in _METADATA_KEYS
        if base.document.get(key) != target.document.get(key)
    ]
    base_theme = cast(dict[str, Any], base.document.get("theme_json") or {})
    target_theme = cast(dict[str, Any], target.document.get("theme_json") or {})
    theme_changed = _dict_changed_keys(base_theme, target_theme)
    base_chrome = cast(dict[str, Any], base.document.get("chrome_json") or {})
    target_chrome = cast(
        dict[str, Any], target.document.get("chrome_json") or {}
    )
    chrome_changed = _dict_changed_keys(base_chrome, target_chrome)
    node_diffs, binding_diffs = _diff_nodes_and_bindings(
        base.document, target.document
    )
    interaction_diffs = _diff_interactions(base_chrome, target_chrome)
    scopes = _collect_scopes(
        metadata_changed,
        theme_changed,
        chrome_changed,
        node_diffs,
        binding_diffs,
        interaction_diffs,
    )
    return SnapshotCompareOut(
        dashboard_id=dashboard_id,
        base_label=base.label,
        base_version=base.version,
        is_base_restorable=base.is_restorable,
        target_label=target.label,
        target_version=target.version,
        is_target_restorable=target.is_restorable,
        is_identical=not scopes,
        change_scopes=scopes,
        metadata_changed_fields=metadata_changed,
        theme_changed_keys=theme_changed,
        chrome_changed_keys=chrome_changed,
        node_diffs=node_diffs,
        binding_diffs=binding_diffs,
        interaction_diffs=interaction_diffs,
    )


def _collect_scopes(
    metadata_changed: list[str],
    theme_changed: list[str],
    chrome_changed: list[str],
    node_diffs: list[SnapshotNodeDiffOut],
    binding_diffs: list[SnapshotBindingDiffOut],
    interaction_diffs: list[SnapshotInteractionDiffOut],
) -> list[str]:
    """根据各维度差异汇总受影响的变更范围标签列表。

    Args: metadata_changed, theme_changed, chrome_changed, node_diffs,
        binding_diffs, interaction_diffs。
    """
    scopes: list[str] = []
    if metadata_changed:
        scopes.append("metadata")
    if theme_changed:
        scopes.append("theme")
    if chrome_changed:
        scopes.append("chrome")
    if any(
        diff.change_kind in {"added", "removed"}
        or any(fld in _GEOMETRY_KEYS for fld in diff.changed_fields)
        for diff in node_diffs
    ):
        scopes.append("layout")
    if any(diff.changed_config_paths for diff in node_diffs):
        scopes.append("config")
    if binding_diffs:
        scopes.append("bindings")
    if interaction_diffs:
        scopes.append("interactions")
    return scopes

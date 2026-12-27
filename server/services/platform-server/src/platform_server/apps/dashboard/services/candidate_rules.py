"""大屏候选修改的纯内存共享校验规则（联动节点引用与共享 2D 样式影响）。"""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Mapping
from collections.abc import Set as AbstractSet
from dataclasses import dataclass
from typing import Any, cast

from platform_server.apps.dashboard.schemas.snapshot import (
    CandidateDashboardPatch,
)

__all__ = [
    "CandidateDashboardPatch",
    "InteractionRuleCheck",
    "SharedStyleImpact",
    "collect_rule_targets",
    "extract_delta_impacts",
    "inspect_interaction_rule",
    "resolve_node_ref",
    "shared_style_multi_node_impacts",
]

_NODE_TARGET_ACTIONS = frozenset({"show", "hide", "toggle"})  # 节点显隐动作


@dataclass(frozen=True)
class InteractionRuleCheck:
    """封装单条联动规则的纯内存节点引用核对与跨屏目标提取结果。"""

    rule_index: int
    action_type: str
    has_source: bool
    is_source_missing: bool
    source_ref: str | None
    target_node_refs: tuple[str, ...]
    missing_target_nodes: tuple[tuple[str, str | None], ...]
    dashboard_targets: tuple[tuple[str, object], ...]


@dataclass(frozen=True)
class SharedStyleImpact:
    """封装影响超过一台设备的 2D 共享样式影响摘要。"""

    style_id: str
    affected_node_count: int


def resolve_node_ref(
    raw: object,
    node_ids: AbstractSet[str],
    client_keys: AbstractSet[str],
) -> tuple[bool, str | None]:
    """判断联动节点引用是否命中节点标识或稳定键集合。

    Args: raw, node_ids, client_keys。
    """
    if not isinstance(raw, str) or not raw.strip():
        return False, None
    text = raw.strip()
    if text in client_keys or text in node_ids:
        return True, text
    try:
        normalized = str(uuid.UUID(text))
    except ValueError:
        return False, text
    return normalized in node_ids, text


def _set_active_targets(
    action: Mapping[str, Any], path: str
) -> list[tuple[str, object]]:
    """提取 setActive 联动动作中各分组的目标节点列表。Args: action, path。"""
    groups = action.get("groups")
    if not isinstance(groups, list):
        return []
    found: list[tuple[str, object]] = []
    for group_index, group in enumerate(cast(list[object], groups)):
        raw_items = (
            cast(dict[str, Any], group).get("targets")
            if isinstance(group, dict)
            else None
        )
        if isinstance(raw_items, list):
            found.extend(
                (f"{path}.groups[{group_index}].targets[{target_index}]", item)
                for target_index, item in enumerate(
                    cast(list[object], raw_items)
                )
            )
    return found


def collect_rule_targets(
    action: Mapping[str, Any], path: str
) -> tuple[list[tuple[str, object]], list[tuple[str, object]]]:
    """提取单条联动动作中的本屏节点目标与跨屏大屏目标列表。

    Args: action, path。
    """
    kind = str(action.get("type") or "")
    node_targets: list[tuple[str, object]] = []
    dash_targets: list[tuple[str, object]] = []
    if kind in _NODE_TARGET_ACTIONS:
        raw_targets = action.get("targets")
        items = (
            cast(list[object], raw_targets)
            if isinstance(raw_targets, list)
            else []
        )
        node_targets = [
            (f"{path}.targets[{i}]", v) for i, v in enumerate(items)
        ]
    elif kind == "setActive":
        node_targets = _set_active_targets(action, path)
    elif kind == "openModal":
        node_targets = [(f"{path}.target", action.get("target"))]
    elif kind == "navigate":
        dash_targets = [(f"{path}.target", action.get("target"))]
    elif kind == "navigateByValue":
        routes = action.get("routes")
        items = cast(list[object], routes) if isinstance(routes, list) else []
        dash_targets = [
            (
                f"{path}.routes[{index}].target",
                cast(dict[str, Any], route).get("target"),
            )
            for index, route in enumerate(items)
            if isinstance(route, dict)
        ]
    return node_targets, dash_targets


def inspect_interaction_rule(
    index: int,
    rule: Mapping[str, Any],
    *,
    node_ids: AbstractSet[str],
    client_keys: AbstractSet[str],
) -> InteractionRuleCheck:
    """在内存中核对单条联动规则的源节点、本屏目标节点并提取跨屏目标。

    Args: index, rule, node_ids, client_keys。
    """
    rule_path = f"chrome_json.interactions[{index}]"
    source = rule.get("source")
    has_source = isinstance(source, dict)
    is_source_missing = False
    source_ref: str | None = None
    if has_source:
        is_hit, source_ref = resolve_node_ref(
            cast(dict[str, Any], source).get("nodeId"),
            node_ids,
            client_keys,
        )
        is_source_missing = not is_hit
    action = rule.get("action")
    action_body = (
        cast(dict[str, Any], action) if isinstance(action, dict) else {}
    )
    node_targets, dash_targets = collect_rule_targets(
        action_body, f"{rule_path}.action"
    )
    resolved_nodes: list[str] = []
    missing_targets: list[tuple[str, str | None]] = []
    for field_path, raw_target in node_targets:
        is_hit, text = resolve_node_ref(raw_target, node_ids, client_keys)
        if text is not None:
            resolved_nodes.append(text)
        if not is_hit:
            missing_targets.append((field_path, text))
    return InteractionRuleCheck(
        rule_index=index,
        action_type=str(action_body.get("type") or ""),
        has_source=has_source,
        is_source_missing=is_source_missing,
        source_ref=source_ref,
        target_node_refs=tuple(resolved_nodes),
        missing_target_nodes=tuple(missing_targets),
        dashboard_targets=tuple(dash_targets),
    )


def extract_delta_impacts(delta: Mapping[str, Any]) -> list[dict[str, object]]:
    """从节点配置变更增量映射中提取全部样式影响条目。Args: delta。"""
    impacts: list[dict[str, object]] = []
    for value in delta.values():
        impact = (
            cast(dict[str, Any], value).get("impact")
            if isinstance(value, dict)
            else None
        )
        if isinstance(impact, dict):
            impacts.append(cast(dict[str, object], impact))
    return impacts


def shared_style_multi_node_impacts(
    impacts: Iterable[object],
) -> list[SharedStyleImpact]:
    """筛选影响超过一台设备的共享 2D 样式影响条目。Args: impacts。"""
    found: list[SharedStyleImpact] = []
    for raw in impacts:
        if not isinstance(raw, Mapping):
            continue
        impact = cast(Mapping[str, object], raw)
        count = impact.get("affected_node_count")
        if (
            impact.get("scope") == "shared_style"
            and isinstance(count, int)
            and not isinstance(count, bool)
            and count > 1
        ):
            found.append(
                SharedStyleImpact(
                    style_id=str(impact.get("style_id") or ""),
                    affected_node_count=count,
                )
            )
    return found

"""提供大屏 chrome_json.interactions 联动结构的无状态底层访问原语。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from typing import Any, cast

from platform_server.apps.dashboard.services._json_helpers import dict_items

__all__ = [
    "CLOSE_MODAL_ACTION",
    "INTERACTIONS_CHROME_KEY",
    "NAVIGATE_ACTION",
    "NAVIGATE_ACTIONS",
    "NAVIGATE_BY_VALUE_ACTION",
    "NODE_TARGET_ACTIONS",
    "OPEN_MODAL_ACTION",
    "SET_ACTIVE_ACTION",
    "as_dict",
    "extract_action_dashboard_target_ids",
    "extract_action_node_target_ids",
    "extract_interaction_rules",
    "iter_action_dashboard_targets",
    "iter_action_node_targets",
    "parse_uuid",
]

INTERACTIONS_CHROME_KEY = "interactions"  # 外观配置中联动规则列表键名
NODE_TARGET_ACTIONS = frozenset({"show", "hide", "toggle"})  # 节点显隐动作集
SET_ACTIVE_ACTION = "setActive"  # 互斥分组切换动作名
OPEN_MODAL_ACTION = "openModal"  # 打开弹窗动作名
CLOSE_MODAL_ACTION = "closeModal"  # 关闭弹窗动作名
NAVIGATE_ACTION = "navigate"  # 直接跨屏跳转动作名
NAVIGATE_BY_VALUE_ACTION = "navigateByValue"  # 按值跨屏跳转动作名
NAVIGATE_ACTIONS = frozenset(  # 跨屏跳转动作集合
    {NAVIGATE_ACTION, NAVIGATE_BY_VALUE_ACTION}
)


def as_dict(value: object) -> dict[str, Any] | None:
    """将输入值窄化为字典对象，非字典时返回 None。Args: value。"""
    if not isinstance(value, dict):
        return None
    return cast(dict[str, Any], value)


def parse_uuid(value: object) -> uuid.UUID | None:
    """将字符串解析为 UUID，非字符串或格式非法时返回 None。Args: value。"""
    if not isinstance(value, str):
        return None
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def extract_interaction_rules(
    chrome_json: Mapping[str, Any] | None,
    *,
    should_drop_empty: bool = False,
) -> list[dict[str, Any]]:
    """从外观配置中提取联动规则字典列表并可选过滤空字典。

    Args: chrome_json, should_drop_empty。
    """
    if chrome_json is None:
        return []
    rules = dict_items(chrome_json.get(INTERACTIONS_CHROME_KEY))
    if should_drop_empty:
        return [rule for rule in rules if rule]
    return rules


def iter_action_node_targets(
    action: Mapping[str, Any], *, action_path: str = "action"
) -> list[tuple[str, object]]:
    """提取联动动作中的本屏节点目标字段路径与原始值列表。

    Args: action, action_path。
    """
    kind = str(action.get("type") or "")
    if kind in NODE_TARGET_ACTIONS:
        raw_targets = action.get("targets")
        if not isinstance(raw_targets, list):
            return []
        return [
            (f"{action_path}.targets[{index}]", item)
            for index, item in enumerate(cast(list[object], raw_targets))
        ]
    if kind == SET_ACTIVE_ACTION:
        raw_groups = action.get("groups")
        if not isinstance(raw_groups, list):
            return []
        found: list[tuple[str, object]] = []
        for group_index, raw_group in enumerate(cast(list[object], raw_groups)):
            group = as_dict(raw_group)
            raw_items = None if group is None else group.get("targets")
            if isinstance(raw_items, list):
                found.extend(
                    (
                        f"{action_path}.groups[{group_index}]"
                        f".targets[{target_index}]",
                        item,
                    )
                    for target_index, item in enumerate(
                        cast(list[object], raw_items)
                    )
                )
        return found
    if kind == OPEN_MODAL_ACTION:
        return [(f"{action_path}.target", action.get("target"))]
    return []


def iter_action_dashboard_targets(
    action: Mapping[str, Any], *, action_path: str = "action"
) -> list[tuple[str, object]]:
    """提取联动动作中的跨屏跳转目标字段路径与原始值列表。

    Args: action, action_path。
    """
    kind = str(action.get("type") or "")
    if kind == NAVIGATE_ACTION:
        return [(f"{action_path}.target", action.get("target"))]
    if kind == NAVIGATE_BY_VALUE_ACTION:
        raw_routes = action.get("routes")
        if not isinstance(raw_routes, list):
            return []
        return [
            (
                f"{action_path}.routes[{index}].target",
                cast(dict[str, Any], route).get("target"),
            )
            for index, route in enumerate(cast(list[object], raw_routes))
            if isinstance(route, dict)
        ]
    return []


def extract_action_node_target_ids(action: Mapping[str, Any]) -> list[str]:
    """提取联动动作中字符串形态的本屏目标节点标识列表。Args: action。"""
    kind = str(action.get("type") or "")
    return [
        value
        for _path, value in iter_action_node_targets(action)
        if isinstance(value, str) and (kind != OPEN_MODAL_ACTION or bool(value))
    ]


def extract_action_dashboard_target_ids(action: Mapping[str, Any]) -> list[str]:
    """提取联动动作中字符串形态的跨屏跳转目标标识列表。Args: action。"""
    return [
        value
        for _path, value in iter_action_dashboard_targets(action)
        if isinstance(value, str)
    ]

"""提供公开视图下大屏联动跳转规则的标识改写与过滤能力。"""

import uuid
from collections.abc import Mapping
from typing import Any

from platform_server.apps.dashboard.services._interaction_primitives import (
    INTERACTIONS_CHROME_KEY,
    NAVIGATE_ACTION,
    NAVIGATE_BY_VALUE_ACTION,
    as_dict,
    extract_action_dashboard_target_ids,
    extract_interaction_rules,
    parse_uuid,
)
from platform_server.apps.dashboard.services._json_helpers import dict_items

__all__ = [
    "INTERACTIONS_CHROME_KEY",
    "NAVIGATE_ACTION",
    "NAVIGATE_BY_VALUE_ACTION",
    "navigate_target_ids",
    "public_chrome",
]


def navigate_target_ids(chrome_json: Mapping[str, Any]) -> set[uuid.UUID]:
    """提取外观配置中所有跨屏跳转规则引用的目标大屏标识。

    Args: chrome_json。
    """
    found: set[uuid.UUID] = set()
    for rule in extract_interaction_rules(chrome_json, should_drop_empty=True):
        action = as_dict(rule.get("action"))
        if action is None:
            continue
        for target in extract_action_dashboard_target_ids(action):
            handle = parse_uuid(target)
            if handle is not None:
                found.add(handle)
    return found


def public_chrome(
    chrome_json: Mapping[str, Any], *, tokens: Mapping[uuid.UUID, str]
) -> dict[str, Any]:
    """生成适用于公开视图的外观配置，将跳转目标改写为公开令牌并移除不可达规则。

    Args: chrome_json, tokens。
    """
    rest = {
        key: value
        for key, value in chrome_json.items()
        if key != INTERACTIONS_CHROME_KEY
    }
    rules = [
        rewritten
        for rewritten in (
            _public_rule(rule, tokens)
            for rule in extract_interaction_rules(
                chrome_json, should_drop_empty=True
            )
        )
        if rewritten is not None
    ]
    if rules:
        rest[INTERACTIONS_CHROME_KEY] = rules
    return rest


def _public_rule(
    rule: Mapping[str, Any], tokens: Mapping[uuid.UUID, str]
) -> dict[str, Any] | None:
    """将单条联动规则改写为公开形态，无可达目标时返回空值。

    Args: rule, tokens。
    """
    action = as_dict(rule.get("action"))
    if action is None:
        return dict(rule)
    kind = action.get("type")
    if kind == NAVIGATE_ACTION:
        token = _token_of(action.get("target"), tokens)
        if token is None:
            return None
        return {**rule, "action": {**action, "target": token}}
    if kind != NAVIGATE_BY_VALUE_ACTION:
        return dict(rule)
    routes = _public_routes(action.get("routes"), tokens)
    if not routes:
        return None
    return {**rule, "action": {**action, "routes": routes}}


def _public_routes(
    raw: object, tokens: Mapping[uuid.UUID, str]
) -> list[dict[str, Any]]:
    """将按值跳转的路由列表改写为公开形态并过滤不可达项。

    Args: raw, tokens。
    """
    routes: list[dict[str, Any]] = []
    for route in dict_items(raw):
        token = _token_of(route.get("target"), tokens)
        if token is not None:
            routes.append({**route, "target": token})
    return routes


def _token_of(target: object, tokens: Mapping[uuid.UUID, str]) -> str | None:
    """根据目标标识解析对应的公开令牌，无效或未发布时返回空值。

    Args: target, tokens。
    """
    handle = parse_uuid(target)
    return None if handle is None else tokens.get(handle)

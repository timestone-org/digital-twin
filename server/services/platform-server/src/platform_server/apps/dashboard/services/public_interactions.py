"""提供公开视图下大屏联动跳转规则的标识改写与过滤能力。"""

import uuid
from collections.abc import Mapping
from typing import Any, cast

INTERACTIONS_CHROME_KEY = "interactions"  # 联动规则字段键
NAVIGATE_ACTION = "navigate"  # 直接跳转动作名
NAVIGATE_BY_VALUE_ACTION = "navigateByValue"  # 按值跳转动作名


def navigate_target_ids(chrome_json: Mapping[str, Any]) -> set[uuid.UUID]:
    """提取外观配置中所有跨屏跳转规则引用的目标大屏标识。

    Args: chrome_json。
    """
    found: set[uuid.UUID] = set()
    for rule in _rules(chrome_json):
        action = _as_record(rule.get("action"))
        if action is None:
            continue
        for target in _targets_of(action):
            handle = _as_uuid(target)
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
            _public_rule(rule, tokens) for rule in _rules(chrome_json)
        )
        if rewritten is not None
    ]
    if rules:
        rest[INTERACTIONS_CHROME_KEY] = rules
    return rest


def _as_record(value: object) -> dict[str, Any] | None:
    """将输入值规范化为映射对象，非对象时返回空值。

    Args: value。
    """
    if not isinstance(value, dict):
        return None
    return cast("dict[str, Any]", value)


def _as_list(value: object) -> list[Any] | None:
    """将输入值规范化为列表对象，非列表时返回空值。

    Args: value。
    """
    if not isinstance(value, list):
        return None
    return cast("list[Any]", value)


def _rules(chrome_json: Mapping[str, Any]) -> list[dict[str, Any]]:
    """从外观配置中提取有效的联动规则列表。

    Args: chrome_json。
    """
    raw = _as_list(chrome_json.get(INTERACTIONS_CHROME_KEY))
    if raw is None:
        return []
    return [item for item in (_as_record(one) for one in raw) if item]


def _targets_of(action: Mapping[str, Any]) -> list[str]:
    """提取单条动作定义中的全部跳转目标标识。

    Args: action。
    """
    kind = action.get("type")
    if kind == NAVIGATE_ACTION:
        target = action.get("target")
        return [target] if isinstance(target, str) else []
    if kind != NAVIGATE_BY_VALUE_ACTION:
        return []
    routes = _as_list(action.get("routes")) or []
    targets: list[str] = []
    for item in routes:
        route = _as_record(item)
        target = None if route is None else route.get("target")
        if isinstance(target, str):
            targets.append(target)
    return targets


def _public_rule(
    rule: Mapping[str, Any], tokens: Mapping[uuid.UUID, str]
) -> dict[str, Any] | None:
    """将单条联动规则改写为公开形态，无可达目标时返回空值。

    Args: rule, tokens。
    """
    action = _as_record(rule.get("action"))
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
    for item in _as_list(raw) or []:
        route = _as_record(item)
        if route is None:
            continue
        token = _token_of(route.get("target"), tokens)
        if token is not None:
            routes.append({**route, "target": token})
    return routes


def _token_of(target: object, tokens: Mapping[uuid.UUID, str]) -> str | None:
    """根据目标标识解析对应的公开令牌，无效或未发布时返回空值。

    Args: target, tokens。
    """
    if not isinstance(target, str):
        return None
    handle = _as_uuid(target)
    return None if handle is None else tokens.get(handle)


def _as_uuid(raw: str) -> uuid.UUID | None:
    """将字符串解析为 UUID，格式无效时返回空值。

    Args: raw。
    """
    try:
        return uuid.UUID(raw)
    except ValueError:
        return None

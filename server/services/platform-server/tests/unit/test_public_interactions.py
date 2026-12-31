"""公开联动规则改写契约测试：仅下发可达跳转并剔除内部标识。"""

import json
import uuid
from typing import Any

from platform_server.apps.dashboard.services.public_interactions import (
    navigate_target_ids,
    public_chrome,
)

TARGET = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c2")  # 目标大屏标识
OTHER = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c3")  # 不可达大屏标识
TOKENS = {TARGET: "tok-target"}  # 可达目标令牌映射


def _rule(action: dict[str, Any], rule_id: str = "r-1") -> dict[str, Any]:
    """构造单条联动规则。

    Args: action, rule_id。
    """
    return {
        "id": rule_id,
        "source": {"nodeId": "n-1", "event": "click"},
        "action": action,
    }


def _chrome(*rules: dict[str, Any]) -> dict[str, Any]:
    """构造携带联动规则的 chrome 字典。

    Args: rules。
    """
    return {"card": {"radius": 8}, "interactions": list(rules)}


def test_a_navigate_target_becomes_the_targets_token() -> None:
    """验证跳转目标标识被改写为对应令牌并保留源信息。"""
    chrome = _chrome(_rule({"type": "navigate", "target": str(TARGET)}))

    rules = public_chrome(chrome, tokens=TOKENS)["interactions"]

    assert rules[0]["action"]["target"] == "tok-target"
    assert rules[0]["source"] == {"nodeId": "n-1", "event": "click"}


def test_an_unpublished_target_takes_the_whole_rule_away() -> None:
    """验证未发布跳转目标会导致整条规则被移除。"""
    chrome = _chrome(_rule({"type": "navigate", "target": str(OTHER)}))

    assert "interactions" not in public_chrome(chrome, tokens=TOKENS)


def test_an_empty_target_takes_the_rule_away_too() -> None:
    """验证空跳转目标会导致整条规则被移除。"""
    chrome = _chrome(_rule({"type": "navigate", "target": ""}))

    assert "interactions" not in public_chrome(chrome, tokens=TOKENS)


def test_value_routes_keep_only_the_reachable_ones() -> None:
    """验证按值跳转仅保留可达路由项并改写为令牌。"""
    chrome = _chrome(
        _rule(
            {
                "type": "navigateByValue",
                "routes": [
                    {"value": "a", "target": str(TARGET)},
                    {"value": "b", "target": str(OTHER)},
                ],
            }
        )
    )

    rules = public_chrome(chrome, tokens=TOKENS)["interactions"]

    assert rules[0]["action"]["routes"] == [
        {"value": "a", "target": "tok-target"}
    ]


def test_value_routes_with_nothing_reachable_take_the_rule_away() -> None:
    """验证无可达路由项的按值跳转规则会被整体移除。"""
    chrome = _chrome(
        _rule(
            {
                "type": "navigateByValue",
                "routes": [{"value": "b", "target": str(OTHER)}],
            }
        )
    )

    assert "interactions" not in public_chrome(chrome, tokens=TOKENS)


def test_in_screen_actions_pass_through_untouched() -> None:
    """验证本屏内交互动作在公开改写后原样保留。"""
    chrome = _chrome(
        _rule({"type": "show", "targets": ["n-2"]}, rule_id="r-show"),
        _rule({"type": "openModal", "target": "n-3"}, rule_id="r-modal"),
    )

    rules = public_chrome(chrome, tokens={})["interactions"]

    assert [item["id"] for item in rules] == ["r-show", "r-modal"]


def test_a_rule_without_an_action_is_left_alone() -> None:
    """验证缺少动作字段的规则被原样透传。"""
    chrome = _chrome({"id": "r-broken", "source": {"nodeId": "n-1"}})

    rules = public_chrome(chrome, tokens={})["interactions"]

    assert rules == [{"id": "r-broken", "source": {"nodeId": "n-1"}}]


def test_a_malformed_interactions_bag_is_simply_dropped() -> None:
    """验证非列表形状的联动集合会被丢弃。"""
    assert public_chrome({"interactions": "坏形状"}, tokens={}) == {}


def test_the_rest_of_the_chrome_bag_is_untouched() -> None:
    """验证联动字段以外的 chrome 属性保持不变。"""
    chrome = {"card": {"radius": 8}, "editor": {"grid": 8}}

    assert public_chrome(chrome, tokens={}) == chrome


def test_no_internal_identifier_survives_the_rewrite() -> None:
    """验证改写输出中不再包含任何内部大屏标识。"""
    chrome = _chrome(
        _rule({"type": "navigate", "target": str(TARGET)}, rule_id="r-1"),
        _rule({"type": "navigate", "target": str(OTHER)}, rule_id="r-2"),
    )

    payload = json.dumps(public_chrome(chrome, tokens=TOKENS))

    assert str(TARGET) not in payload
    assert str(OTHER) not in payload


def test_the_targets_are_collected_for_the_lookup() -> None:
    """验证跳转目标收集覆盖直接跳转与按值路由。"""
    chrome = _chrome(
        _rule({"type": "navigate", "target": str(TARGET)}, rule_id="r-1"),
        _rule(
            {
                "type": "navigateByValue",
                "routes": [{"value": "b", "target": str(OTHER)}],
            },
            rule_id="r-2",
        ),
        _rule({"type": "show", "targets": ["n-2"]}, rule_id="r-3"),
    )

    assert navigate_target_ids(chrome) == {TARGET, OTHER}


def test_a_handle_that_is_not_an_identifier_is_ignored() -> None:
    """验证非 UUID 格式的跳转目标会被安全忽略。"""
    chrome = _chrome(_rule({"type": "navigate", "target": "不是 uuid"}))

    assert navigate_target_ids(chrome) == set()

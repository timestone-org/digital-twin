"""验证节点树的模块类型、父子引用、成环检测与客户端键唯一性契约。"""

import uuid

from lib.utils.ids import uuid7
from platform_server.apps.dashboard.services.drafts import NodeDraft
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.node_rules import check_nodes

CATALOG = load_module_catalog()  # 已加载的模块目录


def draft(
    node_id: uuid.UUID,
    *,
    parent_id: uuid.UUID | None = None,
    module_type: str = "header",
    client_key: str | None = None,
    field_path: str = "",
) -> NodeDraft:
    """构造测试用节点校验草稿。

    Args: node_id, parent_id, module_type, client_key, field_path。
    """
    return NodeDraft(
        node_id=node_id,
        parent_id=parent_id,
        client_key=client_key,
        module_type=module_type,
        field_path=field_path,
    )


def codes(issues: list[object]) -> list[str]:
    """提取校验问题中的排序后错误码列表。

    Args: issues。
    """
    return sorted(item.code for item in issues)


def test_a_tree_of_registered_modules_has_no_issues() -> None:
    """校验合法已注册模块节点树无校验问题。"""
    root = uuid7()
    child = uuid7()
    issues = check_nodes(
        [draft(root), draft(child, parent_id=root, module_type="twin-view")],
        catalog=CATALOG,
    )
    assert issues == []


def test_an_unregistered_module_type_is_reported_on_that_field() -> None:
    """校验未注册模块类型按节点字段上报错误。"""
    issues = check_nodes(
        [draft(uuid7(), module_type="gauge-chart", field_path="nodes[2]")],
        catalog=CATALOG,
    )
    assert [(item.field, item.code) for item in issues] == [
        ("nodes[2].module_type", "module_type_unknown")
    ]


def test_a_parent_outside_the_final_node_set_is_rejected() -> None:
    """校验父节点不在当前节点集合中时报错。"""
    issues = check_nodes([draft(uuid7(), parent_id=uuid7())], catalog=CATALOG)
    assert codes(list(issues)) == ["parent_not_found"]


def test_a_node_pointing_at_itself_is_rejected() -> None:
    """校验节点指向自身作为父节点时报错。"""
    node_id = uuid7()
    issues = check_nodes([draft(node_id, parent_id=node_id)], catalog=CATALOG)
    assert "parent_is_self" in codes(list(issues))


def test_a_two_node_cycle_is_reported_on_both_nodes() -> None:
    """校验两节点成环时两侧均上报成环错误。"""
    first = uuid7()
    second = uuid7()
    issues = check_nodes(
        [draft(first, parent_id=second), draft(second, parent_id=first)],
        catalog=CATALOG,
    )
    assert codes(list(issues)) == ["parent_cycle", "parent_cycle"]


def test_a_three_node_cycle_is_reported_while_a_hanging_child_is_not() -> None:
    """校验三节点环全部报错而外挂子节点不报环错误。"""
    first = uuid7()
    second = uuid7()
    third = uuid7()
    outside = uuid7()
    issues = check_nodes(
        [
            draft(first, parent_id=third),
            draft(second, parent_id=first),
            draft(third, parent_id=second),
            draft(outside, parent_id=third, field_path="nodes[3]"),
        ],
        catalog=CATALOG,
    )
    on_cycle = {item.field for item in issues if item.code == "parent_cycle"}
    assert on_cycle == {"parent_id"}
    assert len([item for item in issues if item.code == "parent_cycle"]) == 3


def test_two_nodes_claiming_one_client_key_conflict() -> None:
    """校验不同节点使用相同客户端键时上报冲突。"""
    issues = check_nodes(
        [
            draft(uuid7(), client_key="header-1"),
            draft(uuid7(), client_key="header-1", field_path="nodes[1]"),
        ],
        catalog=CATALOG,
    )
    assert [(item.field, item.code) for item in issues] == [
        ("nodes[1].client_key", "client_key_taken")
    ]


def test_the_same_node_keeping_its_client_key_is_not_a_conflict() -> None:
    """校验同一节点保留原客户端键不触发冲突。"""
    node_id = uuid7()
    issues = check_nodes(
        [draft(node_id, client_key="header-1")], catalog=CATALOG
    )
    assert issues == []

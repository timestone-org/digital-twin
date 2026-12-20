"""验证整树替换计划的标识分配、重复检测与父节点优先排序契约。"""

import uuid

import pytest

from lib.utils.ids import uuid7
from platform_server.apps.dashboard.errors import LayoutInvalid
from platform_server.apps.dashboard.schemas import (
    BindingCreateIn,
    LayoutNodeIn,
    ReplaceLayoutIn,
)
from platform_server.apps.dashboard.services.layout_plan import (
    build_plan,
    in_parent_first_order,
)
from platform_server.apps.dashboard.services.state import DashboardState


def entry(
    *,
    node_id: uuid.UUID | None = None,
    parent_id: uuid.UUID | None = None,
    bindings: list[BindingCreateIn] | None = None,
) -> LayoutNodeIn:
    """构造测试用布局节点条目。

    Args: node_id, parent_id, bindings。
    """
    return LayoutNodeIn(
        id=node_id,
        parent_id=parent_id,
        module_type="header",
        x_px=0,
        y_px=0,
        width_px=100,
        height_px=50,
        bindings=bindings or [],
    )


def payload(nodes: list[LayoutNodeIn]) -> ReplaceLayoutIn:
    """构造测试用整树替换请求。

    Args: nodes。
    """
    return ReplaceLayoutIn(expected_version=1, nodes=nodes)


def test_a_supplied_node_id_survives_planning() -> None:
    """校验传入的节点 ID 在规划结果中保持不变。"""
    node_id = uuid7()
    plan = build_plan(payload([entry(node_id=node_id)]))
    assert plan.node_ids() == {node_id}


def test_a_node_without_an_id_gets_one() -> None:
    """校验未传入 ID 的节点在规划后获得新 ID。"""
    plan = build_plan(payload([entry()]))
    assert len(plan.node_ids()) == 1


def test_a_supplied_binding_id_survives_planning() -> None:
    """校验传入的绑定 ID 在规划结果中保持不变。"""
    binding_id = uuid7()
    plan = build_plan(
        payload(
            [
                entry(
                    bindings=[
                        BindingCreateIn(
                            id=binding_id,
                            field_key="title",
                            source_kind="static",
                            static_value_json="x",
                        )
                    ]
                )
            ]
        )
    )
    assert plan.binding_ids() == {binding_id}


def test_two_entries_claiming_one_id_are_rejected() -> None:
    """校验重复节点 ID 抛出重复错误。"""
    node_id = uuid7()
    with pytest.raises(LayoutInvalid) as failure:
        build_plan(payload([entry(node_id=node_id), entry(node_id=node_id)]))
    assert [item.code for item in failure.value.details] == ["duplicate_id"]


def test_the_duplicate_id_error_points_at_the_second_entry() -> None:
    """校验重复 ID 错误定位到后续冲突条目字段。"""
    node_id = uuid7()
    with pytest.raises(LayoutInvalid) as failure:
        build_plan(payload([entry(node_id=node_id), entry(node_id=node_id)]))
    assert [item.field for item in failure.value.details] == ["nodes[1].id"]


def test_drafts_carry_the_index_of_the_entry_they_came_from() -> None:
    """校验节点草稿携带对应的请求路径索引。"""
    plan = build_plan(payload([entry(), entry()]))
    assert [draft.field_path for draft in plan.node_drafts()] == [
        "nodes[0]",
        "nodes[1]",
    ]


def test_binding_drafts_carry_the_nested_path() -> None:
    """校验绑定草稿携带嵌套的请求路径索引。"""
    plan = build_plan(
        payload(
            [
                entry(
                    bindings=[
                        BindingCreateIn(
                            field_key="title",
                            source_kind="static",
                            static_value_json="x",
                        )
                    ]
                )
            ]
        )
    )
    assert [
        draft.field_path
        for draft in plan.binding_drafts(DashboardState([], []))
    ] == ["nodes[0].bindings[0]"]


def test_children_are_ordered_after_their_parents() -> None:
    """校验父节点排序在子节点之前。"""
    parent_id = uuid7()
    child_id = uuid7()
    plan = build_plan(
        payload(
            [
                entry(node_id=child_id, parent_id=parent_id),
                entry(node_id=parent_id),
            ]
        )
    )
    ordered = [node.node_id for node in in_parent_first_order(plan.nodes)]
    assert ordered == [parent_id, child_id]


def test_nodes_that_cannot_be_ordered_are_still_all_returned() -> None:
    """校验循环依赖节点在排序结果中均被保留。"""
    first = uuid7()
    second = uuid7()
    plan = build_plan(
        payload(
            [
                entry(node_id=first, parent_id=second),
                entry(node_id=second, parent_id=first),
            ]
        )
    )
    ordered = {node.node_id for node in in_parent_first_order(plan.nodes)}
    assert ordered == {first, second}


def test_a_node_whose_parent_lives_outside_the_batch_keeps_its_place() -> None:
    """校验父节点不在当前批次的节点仍保留在排序结果中。"""
    outside = uuid7()
    node_id = uuid7()
    plan = build_plan(payload([entry(node_id=node_id, parent_id=outside)]))
    ordered = [node.node_id for node in in_parent_first_order(plan.nodes)]
    assert ordered == [node_id]

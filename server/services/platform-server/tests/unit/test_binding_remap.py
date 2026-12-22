"""验证 2D 与 3D 孪生配置变更时的绑定重映射、歧义拦截与原子落库契约。"""

from __future__ import annotations

import uuid
from copy import deepcopy
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import ValidationFailed
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas import NodeUpdateIn
from platform_server.apps.dashboard.schemas.node_edits import (
    EditBatch,
    NodeEdit,
)
from platform_server.apps.dashboard.services import (
    StaticPointCatalog,
    ValidationContext,
    node_edits,
    node_service,
)
from platform_server.apps.dashboard.services.binding_remap import (
    BindingSnapshot,
    apply_db_binding_remap,
    plan_binding_remap,
    resolve_twin2d_binding_rows,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.state import DashboardState
from platform_server.apps.mcp.candidates import candidate


def _boiler_twin2d() -> dict[str, Any]:
    """构造含两台锅炉共享样式与两条有效槽的 2D 孪生测试配置。"""
    return {
        "version": 1,
        "canvas": {"width": 1200, "height": 720},
        "styles": [
            {
                "id": "boiler",
                "name": "锅炉",
                "size": {"w": 220, "h": 140},
                "slots": [
                    {
                        "key": "pressure",
                        "label": "产汽压力",
                        "kind": "live",
                        "unit": "MPa",
                    },
                    {
                        "key": "flow",
                        "label": "瞬时流量",
                        "kind": "live",
                        "unit": "t/h",
                    },
                    {
                        "key": "unused_slot",
                        "label": "未引用槽",
                        "kind": "live",
                        "unit": "",
                    },
                ],
                "prims": [
                    {
                        "id": "p_title",
                        "kind": "txt",
                        "src": {"kind": "label"},
                        "at": {"kind": "abs", "left": 12, "top": 12},
                    },
                    {
                        "id": "p_pressure_val",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "pressure"},
                        "at": {"kind": "abs", "left": 120, "top": 51},
                    },
                    {
                        "id": "p_flow_val",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "flow"},
                        "at": {"kind": "abs", "left": 120, "top": 85},
                    },
                ],
                "ports": [{"id": "out", "name": "出口"}],
                "variants": [],
            }
        ],
        "edgeStyles": [],
        "nodes": [
            {
                "id": "b1",
                "styleId": "boiler",
                "label": "1号锅炉",
                "x": 200,
                "y": 200,
                "w": 220,
                "h": 140,
            },
            {
                "id": "b2",
                "styleId": "boiler",
                "label": "2号锅炉",
                "x": 520,
                "y": 200,
                "w": 220,
                "h": 140,
            },
        ],
        "edges": [
            {
                "id": "pipe-1",
                "from": {"nodeId": "b1", "portId": "out"},
                "to": {"nodeId": "b2", "portId": "out"},
            }
        ],
        "marks": [],
    }


def _twin3d_doc() -> dict[str, Any]:
    """构造含两套 3D 实体与全部 9 类数组绑定槽的孪生测试配置。"""
    return {
        "model": {
            "animations": {
                "controls": [
                    {"clip": "fan_a", "name": "风机A"},
                    {"clip": "fan_b", "name": "风机B"},
                ]
            },
            "effect": {
                "variables": [
                    {"key": "temp_a", "label": "温度A", "mode": "point"},
                    {"key": "temp_b", "label": "温度B", "mode": "point"},
                ]
            },
        },
        "parts": [
            {
                "id": "part-1",
                "name": "主机1",
                "tint": {"mode": "stops", "stops": []},
                "effect": {"enabled": True, "mode": "point"},
                "detail": {"fields": [{"key": "kw", "label": "功率"}]},
            },
            {
                "id": "part-2",
                "name": "主机2",
                "tint": {"mode": "stops", "stops": []},
                "effect": {"enabled": True, "mode": "point"},
                "detail": {"fields": [{"key": "kw", "label": "功率"}]},
            },
        ],
        "anchors": [
            {"id": "anc-1", "name": "锚点1"},
            {"id": "anc-2", "name": "锚点2"},
        ],
        "panels": [
            {
                "id": "pan-1",
                "name": "面板1",
                "fields": [{"key": "p", "label": "压力"}],
            },
            {
                "id": "pan-2",
                "name": "面板2",
                "fields": [{"key": "p", "label": "压力"}],
            },
        ],
        "arrows": [
            {"id": "arr-1", "name": "箭头1"},
            {"id": "arr-2", "name": "箭头2"},
        ],
        "flows": [
            {"id": "flow-1", "name": "流线1"},
            {"id": "flow-2", "name": "流线2"},
        ],
    }


def test_dt01_effective_slots_exclude_unreferenced_custom_slots() -> None:
    """验证 2D 有效槽解析与前端同口径忽略未被图元或表达式引用的槽位。"""
    table = resolve_twin2d_binding_rows(_boiler_twin2d())
    node_rows = [row for row in table.rows if row.slot_key == "nodeValues"]
    assert [(row.entity_id, row.entity_slot) for row in node_rows] == [
        ("b1", "pressure"),
        ("b1", "flow"),
        ("b2", "pressure"),
        ("b2", "flow"),
    ]


def test_dt01_candidate_remaps_twin2d_bindings_on_node_swap() -> None:
    """验证 2D 预览重排锅炉顺序时同步迁移节点读数、状态、连线与派生绑定。"""
    catalog = load_module_catalog()
    node_id = str(uuid.uuid4())
    twin2d = _boiler_twin2d()
    swapped = deepcopy(twin2d)
    swapped["nodes"] = [swapped["nodes"][1], swapped["nodes"][0]]
    doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 27,
        "nodes": [
            {
                "id": node_id,
                "module_type": "twin-2d-view",
                "x": 0,
                "y": 0,
                "w": 1200,
                "h": 720,
                "z_index": 0,
                "is_visible": True,
                "config_json": {"twin2d": twin2d},
                "bindings": [
                    {
                        "id": "bind-p1",
                        "field_key": "nodeValues[0].value",
                        "source_kind": "opcua",
                        "node_key": "src:b1_pressure",
                    },
                    {
                        "id": "bind-s1",
                        "field_key": "nodeStatus[0].status",
                        "source_kind": "opcua",
                        "node_key": "src:b1_status",
                    },
                    {
                        "id": "bind-e1",
                        "field_key": "edgeValues[0].active",
                        "source_kind": "opcua",
                        "node_key": "src:pipe1_active",
                    },
                    {
                        "id": "bind-cmp",
                        "field_key": "nodeValues[1].value",
                        "source_kind": "computed",
                        "compute_json": {
                            "op": "sum",
                            "inputs": ["nodeValues[0].value"],
                        },
                    },
                ],
            }
        ],
    }
    batch = EditBatch.model_validate(
        {
            "expected_version": 27,
            "edits": [
                {"node_id": node_id, "set_config": {"twin2d": swapped}},
            ],
        }
    )
    updated, diff = candidate(doc, batch, catalog)
    by_id = {b["id"]: b for b in updated["nodes"][0]["bindings"]}
    assert by_id["bind-p1"]["field_key"] == "nodeValues[2].value"
    assert by_id["bind-s1"]["field_key"] == "nodeStatus[1].status"
    assert by_id["bind-e1"]["field_key"] == "edgeValues[0].active"
    assert by_id["bind-cmp"]["field_key"] == "nodeValues[3].value"
    assert by_id["bind-cmp"]["compute_json"]["inputs"] == [
        "nodeValues[2].value"
    ]
    assert len(diff[0]["binding_remaps"]) == 4


def test_dt01_remaps_on_prepend_and_slot_reorder_and_keeps_style_only() -> None:
    """验证头部插入设备、调整槽位顺序均正确重映射，纯样式修改保持绑定不变。"""
    base = _boiler_twin2d()
    bindings = [
        BindingSnapshot("b-p", "nodeValues[0].value", "opcua"),
        BindingSnapshot("b-s", "nodeStatus[0].status", "opcua"),
    ]
    prepended = deepcopy(base)
    prepended["nodes"].insert(
        0, {"id": "b0", "styleId": "boiler", "label": "0号锅炉"}
    )
    plan_prepend = plan_binding_remap(
        "twin-2d-view", {"twin2d": base}, {"twin2d": prepended}, bindings
    )
    assert plan_prepend.field_key_updates == {
        "b-p": "nodeValues[2].value",
        "b-s": "nodeStatus[1].status",
    }

    reordered_slots = deepcopy(base)
    reordered_slots["styles"][0]["slots"] = [
        reordered_slots["styles"][0]["slots"][1],
        reordered_slots["styles"][0]["slots"][0],
    ]
    plan_slots = plan_binding_remap(
        "twin-2d-view", {"twin2d": base}, {"twin2d": reordered_slots}, bindings
    )
    assert plan_slots.field_key_updates == {"b-p": "nodeValues[1].value"}

    pure_style = deepcopy(base)
    pure_style["styles"][0]["prims"][0]["at"]["top"] = 24
    plan_noop = plan_binding_remap(
        "twin-2d-view", {"twin2d": base}, {"twin2d": pure_style}, bindings
    )
    assert not plan_noop.has_changes


def test_dt01_builtin_preset_style_swap_remaps_accurately() -> None:
    """验证使用内置预置样式的 2D 节点交换顺序时同样按有效槽重映射。"""
    before: dict[str, Any] = {
        "styles": [],
        "nodes": [
            {"id": "tank-1", "styleId": "water-tank", "label": "1号水箱"},
            {"id": "tank-2", "styleId": "water-tank", "label": "2号水箱"},
        ],
        "edges": [],
    }
    after = deepcopy(before)
    after["nodes"] = [after["nodes"][1], after["nodes"][0]]
    plan = plan_binding_remap(
        "twin-2d-view",
        {"twin2d": before},
        {"twin2d": after},
        [BindingSnapshot("b-t1", "nodeValues[0].value", "opcua")],
    )
    assert plan.field_key_updates == {"b-t1": "nodeValues[2].value"}


@pytest.mark.parametrize(
    ("mutator_name", "expected_code"),
    [
        ("delete_bound_node", "binding_remap_deleted_target"),
        ("duplicate_node_id", "binding_remap_ambiguous_identity"),
        ("missing_node_id", "binding_remap_missing_identity"),
        ("unknown_style_id", "binding_remap_unknown_style"),
        ("delete_computed_input", "binding_remap_computed_input_lost"),
    ],
)
def test_dt01_blocks_loss_duplicates_missing_id_and_unknown_style(
    mutator_name: str, expected_code: str
) -> None:
    """验证删除已绑定实体、重复/缺失标识与未知样式均阻断并报告具体详情。

    Args: mutator_name, expected_code。
    """
    base = _boiler_twin2d()
    after = deepcopy(base)
    bindings = [
        BindingSnapshot("b-p1", "nodeValues[0].value", "opcua"),
    ]
    if mutator_name == "delete_bound_node":
        after["nodes"] = [after["nodes"][1]]
    elif mutator_name == "duplicate_node_id":
        after["nodes"][1]["id"] = "b1"
    elif mutator_name == "missing_node_id":
        after["nodes"][1]["id"] = ""
    elif mutator_name == "unknown_style_id":
        after["nodes"][1]["styleId"] = "nonexistent-style"
    elif mutator_name == "delete_computed_input":
        after["nodes"] = [after["nodes"][0]]
        bindings = [
            BindingSnapshot(
                "b-cmp",
                "nodeValues[0].value",
                "computed",
                {"op": "sum", "inputs": ["nodeValues[2].value"]},
            )
        ]
    with pytest.raises(ValidationFailed) as exc_info:
        plan_binding_remap(
            "twin-2d-view", {"twin2d": base}, {"twin2d": after}, bindings
        )
    assert any(
        detail.code == expected_code for detail in exc_info.value.details
    )


def test_dt01_candidate_remaps_twin3d_bindings_on_array_reorder() -> None:
    """验证 3D 预览重排全部 9 类实体与变量数组时同步迁移绑定槽。"""
    catalog = load_module_catalog()
    node_id = str(uuid.uuid4())
    twin = _twin3d_doc()
    reordered = deepcopy(twin)
    reordered["model"]["animations"]["controls"].reverse()
    reordered["model"]["effect"]["variables"].reverse()
    reordered["parts"].reverse()
    reordered["anchors"].reverse()
    reordered["panels"].reverse()
    reordered["arrows"].reverse()
    reordered["flows"].reverse()
    doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 5,
        "nodes": [
            {
                "id": node_id,
                "module_type": "twin-view",
                "x": 0,
                "y": 0,
                "w": 800,
                "h": 600,
                "z_index": 0,
                "is_visible": True,
                "config_json": {"twin": twin},
                "bindings": [
                    {
                        "id": bid,
                        "field_key": fkey,
                        "source_kind": "opcua",
                        "node_key": nkey,
                    }
                    for bid, fkey, nkey in (
                        ("b-anim", "animationValues[0].value", "src:anim"),
                        ("b-mvar", "modelEffectValues[0].value", "src:temp_a"),
                        ("b-part", "partValues[0].value", "src:p1"),
                        ("b-peff", "partEffectValues[0].value", "src:p1_eff"),
                        ("b-anc", "anchorValues[0].value", "src:a1"),
                        ("b-pan", "panelValues[0].value", "src:pan1"),
                        ("b-arr", "arrowValues[0].value", "src:arr1"),
                        ("b-flow", "flowValues[0].active", "src:flow1"),
                        ("b-pfld", "partFieldValues[0].value", "src:p1_kw"),
                    )
                ],
            }
        ],
    }
    batch = EditBatch.model_validate(
        {
            "expected_version": 5,
            "edits": [
                {"node_id": node_id, "set_config": {"twin": reordered}},
            ],
        }
    )
    updated, _ = candidate(doc, batch, catalog)
    by_id = {b["id"]: b for b in updated["nodes"][0]["bindings"]}
    assert by_id["b-anim"]["field_key"] == "animationValues[1].value"
    assert by_id["b-mvar"]["field_key"] == "modelEffectValues[1].value"
    assert by_id["b-part"]["field_key"] == "partValues[1].value"
    assert by_id["b-peff"]["field_key"] == "partEffectValues[1].value"
    assert by_id["b-anc"]["field_key"] == "anchorValues[1].value"
    assert by_id["b-pan"]["field_key"] == "panelValues[1].value"
    assert by_id["b-arr"]["field_key"] == "arrowValues[1].value"
    assert by_id["b-flow"]["field_key"] == "flowValues[1].active"
    assert by_id["b-pfld"]["field_key"] == "partFieldValues[1].value"


def test_dt01_twin3d_blocks_removing_tint_from_bound_part() -> None:
    """验证 3D 移除已绑定染色部件的 tint 配置时阻断静默错绑。"""
    before = _twin3d_doc()
    after = deepcopy(before)
    after["parts"][0]["tint"] = None
    with pytest.raises(ValidationFailed) as exc_info:
        plan_binding_remap(
            "twin-view",
            {"twin": before},
            {"twin": after},
            [BindingSnapshot("b-part", "partValues[0].value", "opcua")],
        )
    assert exc_info.value.details[0].code == "binding_remap_deleted_target"


async def test_dt01_apply_targets_and_two_phase_swap_park_before_assign(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证节点保存互换两条已绑定槽时先暂存过渡键再落目标键避免唯一约束冲突。

    Args: monkeypatch。
    """
    catalog = load_module_catalog()
    node_id = uuid.uuid4()
    dashboard_id = uuid.uuid4()
    twin2d = _boiler_twin2d()
    swapped = deepcopy(twin2d)
    swapped["nodes"] = [swapped["nodes"][1], swapped["nodes"][0]]
    node = DashboardNode(
        id=node_id,
        dashboard_id=dashboard_id,
        parent_id=None,
        client_key="twin2d-main",
        module_type="twin-2d-view",
        x_px=0,
        y_px=0,
        width_px=1200,
        height_px=720,
        z_index=0,
        is_visible=True,
        config_json={"twin2d": twin2d},
    )
    bind_b1 = DashboardBinding(
        id=uuid.uuid4(),
        node_id=node_id,
        field_key="nodeValues[0].value",
        source_kind="opcua",
        node_key="src:b1_pressure",
    )
    bind_b2 = DashboardBinding(
        id=uuid.uuid4(),
        node_id=node_id,
        field_key="nodeValues[2].value",
        source_kind="opcua",
        node_key="src:b2_pressure",
    )
    flush_snapshots: list[tuple[str, str]] = []

    async def record_flush() -> None:
        """记录每次 flush 时两条绑定的 field_key 状态。"""
        flush_snapshots.append((bind_b1.field_key, bind_b2.field_key))

    session = AsyncMock(spec=AsyncSession)
    session.flush.side_effect = record_flush
    monkeypatch.setattr(
        node_edits, "edit_targets", AsyncMock(return_value={node_id: node})
    )
    monkeypatch.setattr(
        node_edits.binding_crud,
        "list_by_nodes",
        AsyncMock(return_value=[bind_b1, bind_b2]),
    )
    batch = EditBatch(
        expected_version=1,
        edits=[NodeEdit(node_id=node_id, set_config={"twin2d": swapped})],
    )
    changed = (
        await node_edits._apply_targets(  # pyright: ignore[reportPrivateUsage]
            session, dashboard_id, batch, catalog
        )
    )
    assert changed == [node_id]
    assert len(flush_snapshots) == 2
    assert flush_snapshots[0][0].startswith("~")
    assert flush_snapshots[0][1].startswith("~")
    assert flush_snapshots[1] == (
        "nodeValues[2].value",
        "nodeValues[0].value",
    )
    await apply_db_binding_remap(
        session,
        [bind_b1, bind_b2],
        plan_binding_remap(
            "twin-2d-view",
            {"twin2d": swapped},
            {"twin2d": swapped},
            [],
        ),
    )


def test_dt01_binding_rows_handles_expressions_variants_and_builtin_slots() -> (
    None
):
    """验证 2D 有效槽解析涵盖嵌套盒、派生表达式、变体补丁与预置节点附加槽。"""
    scene: dict[str, Any] = {
        "styles": [
            {
                "id": "complex",
                "slots": [
                    {"key": "s_a", "kind": "live"},
                    {"key": "s_b", "kind": "live"},
                    {"key": "s_c", "kind": "live"},
                    {"key": "s_d", "kind": "live"},
                    {"key": "s_e", "kind": "live"},
                    {"key": "s_a", "kind": "live"},
                    {
                        "key": "d_ratio",
                        "kind": "derived",
                        "expr": {
                            "kind": "ratio",
                            "num": {"kind": "slot", "slot": "s_a"},
                            "den": {
                                "kind": "scale",
                                "of": {"kind": "slot", "slot": "s_b"},
                            },
                        },
                    },
                    {
                        "key": "d_sum",
                        "kind": "derived",
                        "expr": {
                            "kind": "sum",
                            "of": [
                                {"kind": "slot", "slot": "s_c"},
                                {"kind": "unknown"},
                            ],
                        },
                    },
                ],
                "prims": [
                    {
                        "id": "box_root",
                        "kind": "box",
                        "when": {"kind": "has", "slots": ["s_d"]},
                        "children": [
                            {
                                "id": "txt_ref",
                                "kind": "txt",
                                "when": {
                                    "kind": "not",
                                    "of": {"kind": "slot", "slot": "s_e"},
                                },
                                "src": {"kind": "slot", "slot": "d_ratio"},
                            }
                        ],
                    }
                ],
                "variants": [
                    {
                        "id": "v1",
                        "when": {"kind": "slot", "slot": "s_a"},
                        "patch": {
                            "txt_ref": {
                                "src": {"kind": "slot", "slot": "d_sum"}
                            }
                        },
                    }
                ],
            }
        ],
        "nodes": [
            {"id": "n1", "styleId": "complex", "label": "复杂设备"},
            {
                "id": "t1",
                "styleId": "water-tank",
                "label": "扩展水箱",
                "slots": [
                    {"key": "extra_live", "kind": "live"},
                    {"key": "extra_unused", "kind": "live"},
                ],
                "layers": [
                    {
                        "id": "l1",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "extra_live"},
                    }
                ],
            },
        ],
        "edges": [],
    }
    table = resolve_twin2d_binding_rows(scene)
    node_keys = [
        (row.entity_id, row.entity_slot)
        for row in table.rows
        if row.slot_key == "nodeValues"
    ]
    assert ("n1", "s_a") in node_keys
    assert ("n1", "s_b") in node_keys
    assert ("n1", "s_c") in node_keys
    assert ("n1", "s_d") in node_keys
    assert ("n1", "s_e") in node_keys
    assert ("t1", "extra_live") in node_keys
    assert ("t1", "extra_unused") not in node_keys


async def test_dt01_node_service_update_node_remaps_bindings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单节点更新接口写入 2D 重排配置时同步重映射节点绑定与派生输入。

    Args: monkeypatch。
    """
    dashboard_id = uuid.uuid4()
    node_id = uuid.uuid4()
    twin2d = _boiler_twin2d()
    swapped = deepcopy(twin2d)
    swapped["nodes"] = [swapped["nodes"][1], swapped["nodes"][0]]
    now = datetime.now(UTC)
    dashboard = Dashboard(
        id=dashboard_id,
        project_id=uuid.uuid4(),
        name="锅炉",
        row_version=3,
    )
    node = DashboardNode(
        id=node_id,
        dashboard_id=dashboard_id,
        parent_id=None,
        client_key="twin2d-main",
        module_type="twin-2d-view",
        x_px=0,
        y_px=0,
        width_px=1200,
        height_px=720,
        z_index=0,
        is_visible=True,
        config_json={"twin2d": twin2d},
        created_at=now,
        updated_at=now,
    )
    bind_val = DashboardBinding(
        id=uuid.uuid4(),
        node_id=node_id,
        field_key="nodeValues[0].value",
        source_kind="opcua",
        node_key="src:b1_p",
        created_at=now,
        updated_at=now,
    )
    bind_cmp = DashboardBinding(
        id=uuid.uuid4(),
        node_id=node_id,
        field_key="nodeValues[1].value",
        source_kind="computed",
        compute_json={"op": "sum", "inputs": ["nodeValues[0].value"]},
        created_at=now,
        updated_at=now,
    )
    bind_unmanaged = DashboardBinding(
        id=uuid.uuid4(),
        node_id=node_id,
        field_key="customTitle",
        source_kind="static",
        created_at=now,
        updated_at=now,
    )
    session = AsyncMock(spec=AsyncSession)
    state = DashboardState(
        nodes=[node],
        bindings=[bind_val, bind_cmp, bind_unmanaged],
    )
    monkeypatch.setattr(
        node_service,
        "locked_node",
        AsyncMock(return_value=(node, dashboard)),
    )
    monkeypatch.setattr(
        node_service,
        "load_state",
        AsyncMock(return_value=state),
    )
    monkeypatch.setattr(
        node_service,
        "_check",
        AsyncMock(return_value=None),
    )
    context = ValidationContext(
        catalog=load_module_catalog(),
        points=StaticPointCatalog(),
    )
    updated_node = await node_service.update_node(
        session,
        node_id=node_id,
        payload=NodeUpdateIn(config_json={"twin2d": swapped}),
        context=context,
    )
    assert updated_node.id == node_id
    assert bind_val.field_key == "nodeValues[2].value"
    assert bind_cmp.field_key == "nodeValues[3].value"
    assert bind_cmp.compute_json == {
        "op": "sum",
        "inputs": ["nodeValues[2].value"],
    }
    assert bind_unmanaged.field_key == "customTitle"


def test_dt01_non_twin_module_and_ambiguous_before_id_edge_cases() -> None:
    """验证非孪生模块直接跳过以及旧配置存在重复标识时阻止不安全迁移。"""
    noop = plan_binding_remap("text-block", {}, {"text": "hi"}, [])
    assert not noop.has_changes

    bad_before = _boiler_twin2d()
    bad_before["nodes"][1]["id"] = "b1"
    with pytest.raises(ValidationFailed) as exc_info:
        plan_binding_remap(
            "twin-2d-view",
            {"twin2d": bad_before},
            {"twin2d": _boiler_twin2d()},
            [BindingSnapshot("b1", "nodeValues[0].value", "opcua")],
        )
    assert exc_info.value.details[0].code == "binding_remap_ambiguous_identity"

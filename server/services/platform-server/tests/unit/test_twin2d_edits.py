"""验证 DT-02 按稳定 ID 局部修改 2D 样式、设备、图元与影响范围契约。"""

from __future__ import annotations

import uuid
from copy import deepcopy
from typing import Any

import pytest

from lib.errors import ValidationFailed
from platform_server.apps.dashboard.schemas.node_edits import (
    EditBatch,
    NodeEdit,
)
from platform_server.apps.dashboard.services.edit_values import (
    apply_config_edit,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.twin2d_edits import (
    apply_twin2d_ops,
)
from platform_server.apps.mcp.candidates import candidate


def _six_boiler_twin2d() -> dict[str, Any]:
    """构造包含 6 台共享样式锅炉、端口、槽位、连线与兼容字段的 2D 文档。"""
    return {
        "version": 1,
        "customCompatFlag": "preserve-me",
        "canvas": {"width": 1600, "height": 900, "background": "#0b1220"},
        "styles": [
            {
                "id": "boiler",
                "name": "蒸汽锅炉",
                "size": {"w": 220, "h": 140},
                "defaultStatus": "normal",
                "accent": "#22d3ee",
                "extraStyleCompat": {"keep": True},
                "ports": [{"id": "steam_out", "name": "出口", "side": "right"}],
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
                ],
                "prims": [
                    {
                        "id": "p_card",
                        "kind": "box",
                        "at": {"kind": "fill", "inset": [0, 0, 0, 0]},
                        "children": [
                            {
                                "id": "p_flow_lbl",
                                "kind": "txt",
                                "src": {"kind": "lit", "text": "瞬时流量"},
                                "at": {"kind": "abs", "left": 144, "top": 85},
                                "align": "left",
                                "font": {"size": 12, "color": "#94a3b8"},
                            },
                            {
                                "id": "p_pressure_val",
                                "kind": "txt",
                                "src": {"kind": "slot", "slot": "pressure"},
                                "at": {"kind": "abs", "left": 144, "top": 51},
                                "align": "right",
                                "font": {"size": 16, "color": "#ffffff"},
                            },
                            {
                                "id": "p_flow_val",
                                "kind": "txt",
                                "src": {"kind": "slot", "slot": "flow"},
                                "at": {"kind": "abs", "left": 144, "top": 103},
                                "align": "right",
                                "font": {"size": 16, "color": "#ffffff"},
                            },
                        ],
                    }
                ],
                "variants": [
                    {
                        "id": "v_alarm",
                        "when": {"kind": "status", "in": ["alarm"]},
                        "patch": {"p_flow_lbl": {"font": {"color": "#ef4444"}}},
                        "rootPatch": {"borderColor": "#ef4444"},
                    }
                ],
            }
        ],
        "edgeStyles": [{"id": "steam-pipe", "name": "蒸汽管"}],
        "nodes": [
            {
                "id": f"b{i}",
                "styleId": "boiler",
                "label": f"{i}号锅炉",
                "x": 160 + (i - 1) * 240,
                "y": 240,
                "w": 220,
                "h": 140,
                "status": "normal",
                "extraNodeCompat": i,
                "patch": {},
                "ports": [],
                "slots": [],
                "layers": [],
            }
            for i in range(1, 7)
        ],
        "edges": [
            {
                "id": "pipe-1",
                "styleId": "steam-pipe",
                "from": {"nodeId": "b1", "portId": "steam_out"},
                "to": {"nodeId": "b2", "portId": "steam_out"},
                "route": "ortho",
                "waypoints": [{"x": 300, "y": 240}],
                "label": "主母管",
            }
        ],
        "marks": [{"id": "m1", "kind": "text", "text": "锅炉区"}],
    }


def test_dt02_shared_style_prim_edit_lists_all_six_affected_boilers() -> None:
    """验证修改共享样式图元时准确列出全部 6 台受影响锅炉并保留其余字段。"""
    catalog = load_module_catalog()
    node_id = str(uuid.uuid4())
    twin2d = _six_boiler_twin2d()
    doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 27,
        "nodes": [
            {
                "id": node_id,
                "module_type": "twin-2d-view",
                "x": 0,
                "y": 0,
                "w": 1600,
                "h": 900,
                "z_index": 0,
                "is_visible": True,
                "config_json": {"twin2d": twin2d},
                "bindings": [
                    {
                        "id": "bind-1",
                        "field_key": "nodeValues[0].value",
                        "source_kind": "opcua",
                        "node_key": "src:b1_p",
                    }
                ],
            }
        ],
    }
    batch = EditBatch.model_validate(
        {
            "expected_version": 27,
            "edits": [
                {
                    "node_id": node_id,
                    "twin2d_ops": [
                        {
                            "target": "style_prim",
                            "style_id": "boiler",
                            "prim_id": "p_flow_lbl",
                            "patch": {
                                "at": {"top": 78},
                                "align": "center",
                                "font": {"color": "#38bdf8"},
                                "src": {"kind": "lit", "text": "蒸汽流量"},
                            },
                        }
                    ],
                }
            ],
        }
    )
    updated, diff = candidate(doc, batch, catalog)
    result_scene = updated["nodes"][0]["config_json"]["twin2d"]
    prim = result_scene["styles"][0]["prims"][0]["children"][0]
    assert prim["at"] == {"kind": "abs", "left": 144, "top": 78}
    assert prim["align"] == "center"
    assert prim["font"] == {"size": 12, "color": "#38bdf8"}
    assert prim["src"] == {"kind": "lit", "text": "蒸汽流量"}
    assert result_scene["customCompatFlag"] == "preserve-me"
    assert result_scene["styles"][0]["extraStyleCompat"] == {"keep": True}
    assert result_scene["styles"][0]["ports"] == twin2d["styles"][0]["ports"]
    assert result_scene["styles"][0]["slots"] == twin2d["styles"][0]["slots"]
    assert result_scene["edges"] == twin2d["edges"]
    assert result_scene["marks"] == twin2d["marks"]
    assert updated["nodes"][0]["bindings"][0]["field_key"] == (
        "nodeValues[0].value"
    )
    impact = diff[0]["impact"][0]
    assert impact["scope"] == "shared_style"
    assert impact["affected_node_count"] == 6
    assert [item["id"] for item in impact["affected_nodes"]] == [
        f"b{i}" for i in range(1, 7)
    ]


def test_dt02_single_node_override_leaves_other_five_boilers_untouched() -> (
    None
):
    """验证单台设备覆盖仅修改 1 号锅炉而不污染共享样式及其他 5 台锅炉。"""
    catalog = load_module_catalog()
    node_id = uuid.uuid4()
    twin2d = _six_boiler_twin2d()
    original = deepcopy(twin2d)
    edit = NodeEdit.model_validate(
        {
            "node_id": node_id,
            "twin2d_ops": [
                {
                    "target": "node",
                    "node_id": "b1",
                    "patch": {"label": "1号主锅炉", "x": 180},
                },
                {
                    "target": "node_prim",
                    "node_id": "b1",
                    "prim_id": "p_flow_lbl",
                    "patch": {
                        "at": {"top": 92},
                        "font": {"color": "#f59e0b"},
                    },
                },
            ],
        }
    )
    updated, _ = apply_config_edit(
        {"twin2d": twin2d}, edit, "twin-2d-view", catalog
    )
    scene = updated["twin2d"]
    assert scene["styles"] == original["styles"]
    assert scene["nodes"][0]["label"] == "1号主锅炉"
    assert scene["nodes"][0]["x"] == 180
    assert scene["nodes"][0]["extraNodeCompat"] == 1
    assert scene["nodes"][0]["patch"]["p_flow_lbl"] == {
        "at": {"top": 92},
        "font": {"color": "#f59e0b"},
    }
    assert scene["nodes"][1:] == original["nodes"][1:]


def test_dt02_style_variant_edge_and_canvas_edits_succeed() -> None:
    """验证状态变体、连线与画布的稳定 ID 局部修改均生效。"""
    catalog = load_module_catalog()
    edit = NodeEdit.model_validate(
        {
            "node_id": uuid.uuid4(),
            "twin2d_ops": [
                {
                    "target": "style_variant",
                    "style_id": "boiler",
                    "variant_id": "v_alarm",
                    "patch": {
                        "rootPatch": {"lift": 4, "borderColor": "#dc2626"},
                        "patch": {"p_flow_lbl": {"font": {"size": 14}}},
                    },
                },
                {
                    "target": "edge",
                    "edge_id": "pipe-1",
                    "patch": {"label": "蒸汽母管A", "route": "curve"},
                },
                {
                    "target": "canvas",
                    "patch": {"width": 1920, "pattern": "dots"},
                },
            ],
        }
    )
    updated, _ = apply_config_edit(
        {"twin2d": _six_boiler_twin2d()}, edit, "twin-2d-view", catalog
    )
    scene = updated["twin2d"]
    variant = scene["styles"][0]["variants"][0]
    assert variant["rootPatch"]["lift"] == 4
    assert variant["patch"]["p_flow_lbl"]["font"] == {
        "color": "#ef4444",
        "size": 14,
    }
    assert scene["edges"][0]["label"] == "蒸汽母管A"
    assert scene["edges"][0]["route"] == "curve"
    assert scene["canvas"]["width"] == 1920
    assert scene["canvas"]["pattern"] == "dots"


@pytest.mark.parametrize(
    ("op", "expected_code"),
    [
        (
            {
                "target": "style_prim",
                "style_id": "unknown-style",
                "prim_id": "p_flow_lbl",
                "patch": {"align": "center"},
            },
            "unknown_style_id",
        ),
        (
            {
                "target": "style_prim",
                "style_id": "water-tank",
                "prim_id": "p_flow_lbl",
                "patch": {"align": "center"},
            },
            "builtin_style_readonly",
        ),
        (
            {
                "target": "style_prim",
                "style_id": "boiler",
                "prim_id": "missing_prim",
                "patch": {"align": "center"},
            },
            "unknown_prim_id",
        ),
        (
            {
                "target": "node",
                "node_id": "b999",
                "patch": {"label": "不存在"},
            },
            "unknown_node_id",
        ),
        (
            {
                "target": "style_prim",
                "style_id": "boiler",
                "prim_id": "p_flow_lbl",
                "patch": {"id": "hijack"},
            },
            "invalid_edit",
        ),
        (
            {
                "target": "style_prim",
                "style_id": "boiler",
                "prim_id": "p_card",
                "patch": {"align": "center"},
            },
            "invalid_edit",
        ),
        (
            {
                "target": "style_prim",
                "style_id": "boiler",
                "prim_id": "p_flow_lbl",
                "patch": {"align": "diagonal"},
            },
            "invalid_edit",
        ),
    ],
)
def test_dt02_rejects_unknown_ids_and_invalid_properties(
    op: dict[str, Any], expected_code: str
) -> None:
    """验证未知标识、只读预置样式及非法属性均返回可定位错误码。

    Args: op, expected_code。
    """
    catalog = load_module_catalog()
    edit = NodeEdit.model_validate(
        {"node_id": uuid.uuid4(), "twin2d_ops": [op]}
    )
    with pytest.raises(ValidationFailed) as exc_info:
        apply_config_edit(
            {"twin2d": _six_boiler_twin2d()}, edit, "twin-2d-view", catalog
        )
    assert exc_info.value.details[0].code == expected_code


def test_dt02_rejects_twin2d_ops_on_non_twin2d_module() -> None:
    """验证非 2D 孪生模块拒绝 twin2d_ops 局部编辑。"""
    catalog = load_module_catalog()
    edit = NodeEdit.model_validate(
        {
            "node_id": uuid.uuid4(),
            "twin2d_ops": [{"target": "canvas", "patch": {"width": 1000}}],
        }
    )
    with pytest.raises(ValidationFailed) as exc_info:
        apply_config_edit({}, edit, "text-block", catalog)
    assert exc_info.value.details[0].field == "twin2d_ops"


def test_dt02_style_prim_removing_bound_slot_triggers_dt01_guard() -> None:
    """验证通过 twin2d_ops 取消引用已绑定槽位时仍由 DT-01 防错绑守卫拦截。"""
    catalog = load_module_catalog()
    node_id = str(uuid.uuid4())
    doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 27,
        "nodes": [
            {
                "id": node_id,
                "module_type": "twin-2d-view",
                "x": 0,
                "y": 0,
                "w": 1600,
                "h": 900,
                "z_index": 0,
                "is_visible": True,
                "config_json": {"twin2d": _six_boiler_twin2d()},
                "bindings": [
                    {
                        "id": "bind-flow",
                        "field_key": "nodeValues[1].value",
                        "source_kind": "opcua",
                        "node_key": "src:b1_flow",
                    }
                ],
            }
        ],
    }
    batch = EditBatch.model_validate(
        {
            "expected_version": 27,
            "edits": [
                {
                    "node_id": node_id,
                    "twin2d_ops": [
                        {
                            "target": "style_prim",
                            "style_id": "boiler",
                            "prim_id": "p_flow_val",
                            "patch": {"src": {"kind": "lit", "text": "--"}},
                        }
                    ],
                }
            ],
        }
    )
    with pytest.raises(ValidationFailed) as exc_info:
        candidate(doc, batch, catalog)
    assert exc_info.value.details[0].code == "binding_remap_deleted_target"


def test_dt02_style_top_level_and_missing_twin2d_handling() -> None:
    """验证共享样式顶层属性修改、空操作及缺少 twin2d 文档的边界处理。"""
    catalog = load_module_catalog()
    delta_empty, impact_empty = apply_twin2d_ops(
        {"twin2d": _six_boiler_twin2d()}, [], "twin-2d-view"
    )
    assert delta_empty == {}
    assert impact_empty == []

    edit_style = NodeEdit.model_validate(
        {
            "node_id": uuid.uuid4(),
            "twin2d_ops": [
                {
                    "target": "style",
                    "style_id": "boiler",
                    "patch": {
                        "name": "高压锅炉",
                        "category": "steam",
                        "accent": "#38bdf8",
                        "defaultStatus": "active",
                        "size": {"w": 240, "h": 150},
                        "outline": {"kind": "roundrect", "r": 8},
                    },
                }
            ],
        }
    )
    updated, _ = apply_config_edit(
        {"twin2d": _six_boiler_twin2d()}, edit_style, "twin-2d-view", catalog
    )
    style = updated["twin2d"]["styles"][0]
    assert style["name"] == "高压锅炉"
    assert style["defaultStatus"] == "active"
    assert style["size"] == {"w": 240, "h": 150}
    assert style["outline"] == {"kind": "roundrect", "r": 8}

    with pytest.raises(ValidationFailed) as exc_info:
        apply_config_edit({}, edit_style, "twin-2d-view", catalog)
    assert exc_info.value.details[0].field == "twin2d_ops"


def test_dt02_prim_rich_properties_and_layer_or_builtin_overrides() -> None:
    """验证盒、文本、矢量与图标图元丰富属性合并及图层与内置样式单机覆盖。"""
    catalog = load_module_catalog()
    twin2d = _six_boiler_twin2d()
    twin2d["styles"][0]["prims"].extend(
        [
            {
                "id": "p_vec",
                "kind": "vec",
                "fill": {"kind": "none"},
            },
            {
                "id": "p_ico",
                "kind": "ico",
                "src": {"kind": "none"},
            },
        ]
    )
    twin2d["nodes"][0]["layers"] = [
        {
            "id": "layer_badge",
            "kind": "txt",
            "src": {"kind": "lit", "text": "主"},
            "at": {"kind": "abs", "left": 4, "top": 4},
        }
    ]
    twin2d["nodes"].append(
        {
            "id": "tank-1",
            "styleId": "water-tank",
            "label": "软水箱",
            "x": 900,
            "y": 400,
            "patch": {"p_lbl": {"opacity": 0.8}},
        }
    )
    edit = NodeEdit.model_validate(
        {
            "node_id": uuid.uuid4(),
            "twin2d_ops": [
                {
                    "target": "style_prim",
                    "style_id": "boiler",
                    "prim_id": "p_card",
                    "patch": {
                        "layout": {
                            "flow": "col",
                            "align": "stretch",
                            "justify": "between",
                            "gap": 6,
                            "wrap": False,
                            "pad": [8, 10, 8, 10],
                        },
                        "border": {
                            "width": 1,
                            "style": "solid",
                            "color": "#334155",
                            "sides": {"top": True},
                        },
                        "radius": [6, 6, 6, 6],
                        "fills": [{"kind": "color", "color": "#0f172a"}],
                        "shadows": [{"x": 0, "y": 2, "blur": 8}],
                        "backdropBlur": 4,
                        "clip": True,
                        "cursor": "pointer",
                        "size": {"w": "100%", "h": "auto"},
                        "minWidth": 120,
                        "maxWidth": None,
                        "opacity": 0.95,
                        "z": 2,
                        "rotate": 0,
                        "scale": 1,
                        "hidden": False,
                        "pointerEvents": "auto",
                        "transformOrigin": "center",
                        "when": {"kind": "status", "in": ["normal"]},
                        "anim": {"kind": "pulse"},
                        "transition": {"ms": 200},
                    },
                },
                {
                    "target": "style_prim",
                    "style_id": "boiler",
                    "prim_id": "p_flow_lbl",
                    "patch": {
                        "at": {
                            "kind": "anchor",
                            "anchor": "bc",
                            "dx": 2,
                            "dy": -4,
                            "tx": "-50%",
                            "ty": "0",
                        },
                        "font": {
                            "family": "Inter",
                            "size": 13,
                            "weight": "600",
                            "letterSpacing": 0.5,
                            "color": None,
                        },
                        "lineHeight": 1.4,
                        "baseline": "center",
                        "nowrap": True,
                        "ellipsis": True,
                        "titleAttr": True,
                        "outline": {"width": 1, "color": "#000000"},
                    },
                },
                {
                    "target": "style_prim",
                    "style_id": "boiler",
                    "prim_id": "p_vec",
                    "patch": {
                        "fill": {"kind": "color", "color": "#22d3ee"},
                        "strokes": [{"color": "#0284c7", "width": 2}],
                        "gradients": [{"id": "g1"}],
                        "stretch": True,
                        "shape": {"kind": "rect"},
                    },
                },
                {
                    "target": "style_prim",
                    "style_id": "boiler",
                    "prim_id": "p_ico",
                    "patch": {
                        "src": {"kind": "name", "name": "flame"},
                        "color": "#f97316",
                    },
                },
                {
                    "target": "node_prim",
                    "node_id": "b1",
                    "prim_id": "layer_badge",
                    "patch": {
                        "src": {"kind": "lit", "text": "备"},
                        "outline": None,
                        "when": None,
                    },
                },
                {
                    "target": "node_prim",
                    "node_id": "tank-1",
                    "prim_id": "p_lbl",
                    "patch": {"opacity": None},
                },
            ],
        }
    )
    updated, _ = apply_config_edit(
        {"twin2d": twin2d}, edit, "twin-2d-view", catalog
    )
    scene = updated["twin2d"]
    card = scene["styles"][0]["prims"][0]
    assert card["radius"] == [6, 6, 6, 6]
    assert card["layout"]["flow"] == "col"
    lbl = card["children"][0]
    assert lbl["at"]["kind"] == "anchor"
    assert "color" not in lbl["font"]
    assert scene["nodes"][0]["layers"][0]["src"] == {
        "kind": "lit",
        "text": "备",
    }
    assert "p_lbl" not in scene["nodes"][-1]["patch"]


def test_dt02_node_edge_canvas_and_variant_full_valid_paths() -> None:
    """验证节点全属性、状态变体清理、连线路径点及缺失画布初始化。"""
    catalog = load_module_catalog()
    twin2d = _six_boiler_twin2d()
    twin2d.pop("canvas")
    twin2d["nodes"][0]["tags"] = {"zone": "A", "old": "remove"}
    twin2d["nodes"][0]["layers"] = [
        {"id": "layer_txt", "kind": "txt", "src": {"kind": "lit", "text": "x"}}
    ]
    edit = NodeEdit.model_validate(
        {
            "node_id": uuid.uuid4(),
            "twin2d_ops": [
                {
                    "target": "style_variant",
                    "style_id": "boiler",
                    "variant_id": "v_alarm",
                    "patch": {
                        "when": {"kind": "status", "in": ["warning", "alarm"]},
                        "rootPatch": {
                            "scale": 1.05,
                            "z": 5,
                            "accent": "#f59e0b",
                            "borderColor": None,
                            "shadows": [{"x": 0, "y": 4}],
                        },
                        "patch": {
                            "p_flow_lbl": None,
                            "layer_txt": {"opacity": 0.9},
                        },
                    },
                },
                {
                    "target": "node",
                    "node_id": "b1",
                    "patch": {
                        "x": 120,
                        "y": 180,
                        "w": 240,
                        "h": 160,
                        "rotate": 90,
                        "flipX": True,
                        "flipY": False,
                        "labelPos": "bottom",
                        "badgeShape": "pill",
                        "status": "warning",
                        "accent": "#eab308",
                        "badge": "热备",
                        "badgeColor": "#fde047",
                        "tags": {"zone": "B", "old": None},
                    },
                },
                {
                    "target": "edge",
                    "edge_id": "pipe-1",
                    "patch": {
                        "styleId": "steam-pipe",
                        "route": "straight",
                        "accent": "#38bdf8",
                        "label": "支管",
                        "labelAt": 0.4,
                        "waypoints": [{"x": 100, "y": 200}],
                    },
                },
                {
                    "target": "canvas",
                    "patch": {
                        "width": 1920,
                        "height": 1080,
                        "grid": 20,
                        "showGrid": True,
                        "background": "#020617",
                        "backgroundFit": "contain",
                        "pattern": "grid",
                        "patternColor": "#1e293b",
                        "patternGap": 24,
                        "patternWidth": 1,
                    },
                },
            ],
        }
    )
    updated, _ = apply_config_edit(
        {"twin2d": twin2d}, edit, "twin-2d-view", catalog
    )
    scene = updated["twin2d"]
    variant = scene["styles"][0]["variants"][0]
    assert "borderColor" not in variant["rootPatch"]
    assert "p_flow_lbl" not in variant["patch"]
    assert variant["patch"]["layer_txt"] == {"opacity": 0.9}
    assert scene["nodes"][0]["tags"] == {"zone": "B"}
    assert scene["edges"][0]["labelAt"] == 0.4
    assert scene["canvas"]["showGrid"] is True

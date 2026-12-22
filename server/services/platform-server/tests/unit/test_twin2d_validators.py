"""验证 2D 局部编辑校验器对全部非法补丁与越界字段的拒绝契约。"""

from __future__ import annotations

import uuid
from typing import Any

import pytest

from lib.errors import ValidationFailed
from platform_server.apps.dashboard.schemas.node_edits import NodeEdit
from platform_server.apps.dashboard.services.edit_values import (
    apply_config_edit,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)


def _sample_twin2d() -> dict[str, Any]:
    """构造含自定义样式、图元、变体、节点与连线的 2D 文档。"""
    return {
        "version": 1,
        "canvas": {"width": 1600, "height": 900, "background": "#0b1220"},
        "styles": [
            {
                "id": "boiler",
                "name": "蒸汽锅炉",
                "size": {"w": 220, "h": 140},
                "defaultStatus": "normal",
                "prims": [
                    {
                        "id": "p_card",
                        "kind": "box",
                        "children": [
                            {
                                "id": "p_flow_lbl",
                                "kind": "txt",
                                "src": {"kind": "lit", "text": "流量"},
                            }
                        ],
                    },
                    {"id": "p_vec", "kind": "vec"},
                ],
                "variants": [
                    {
                        "id": "v_alarm",
                        "when": {"kind": "status", "in": ["alarm"]},
                        "patch": {},
                    }
                ],
            }
        ],
        "nodes": [
            {"id": "b1", "styleId": "boiler", "label": "1号锅炉"},
        ],
        "edges": [
            {
                "id": "pipe-1",
                "from": {"nodeId": "b1", "portId": "out"},
                "to": {"nodeId": "b1", "portId": "out"},
            }
        ],
    }


@pytest.mark.parametrize(
    "op",
    [
        {"target": "style", "style_id": "boiler", "patch": {"unknown": 1}},
        {"target": "style", "style_id": "boiler", "patch": {"name": 123}},
        {
            "target": "style",
            "style_id": "boiler",
            "patch": {"defaultStatus": "broken"},
        },
        {"target": "style", "style_id": "boiler", "patch": {"size": "bad"}},
        {"target": "style", "style_id": "boiler", "patch": {"size": {"z": 1}}},
        {"target": "style", "style_id": "boiler", "patch": {"size": {"w": 0}}},
        {"target": "style", "style_id": "boiler", "patch": {"outline": "bad"}},
        {
            "target": "style",
            "style_id": "boiler",
            "patch": {"outline": {"kind": "star"}},
        },
        {
            "target": "style",
            "style_id": "boiler",
            "patch": {"outline": {"r": -2}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"size": {"w": "12px"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"when": "bad"},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"when": {"kind": "unknown"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"at": "bad"},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"at": {"kind": "invalid"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"at": {"left": "12px"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"at": {"dx": True}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"at": {"tx": 12}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"at": {"anchor": "zz"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"at": {"inset": [1, 2]}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"at": {"unknown": 1}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"font": "bad"},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"font": {"badKey": 1}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"font": {"size": "big"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"font": {"weight": True}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"font": {"color": 123}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"src": "bad"},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"src": {"kind": "invalid"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"src": {"kind": "lit", "text": 123}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"src": {"kind": "slot", "slot": "  "}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"radius": "round"},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"outline": "bad"},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"outline": {"width": "1px"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"outline": {"color": 1}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"layout": "bad"},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"layout": {"flow": "grid"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"layout": {"align": "bad"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"layout": {"justify": "bad"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"layout": {"gap": "x"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"layout": {"wrap": "yes"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"layout": {"pad": [1, 2]}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"layout": {"extra": 1}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"border": {"width": "bad"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"border": {"style": "wave"}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"border": {"color": 1}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"border": {"sides": []}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"border": {"extra": 1}},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"opacity": 1.5},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_flow_lbl",
            "patch": {"lineHeight": 0},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"minWidth": "bad"},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"hidden": "no"},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"z": "top"},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"transformOrigin": 0},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_card",
            "patch": {"fills": ["not-dict"]},
        },
        {
            "target": "style_prim",
            "style_id": "boiler",
            "prim_id": "p_vec",
            "patch": {"fill": {"kind": "bad"}},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "missing",
            "patch": {"rootPatch": {"lift": 1}},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "v_alarm",
            "patch": {"badKey": 1},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "v_alarm",
            "patch": {"when": None},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "v_alarm",
            "patch": {"rootPatch": "bad"},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "v_alarm",
            "patch": {"rootPatch": {"badKey": 1}},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "v_alarm",
            "patch": {"rootPatch": {"lift": "high"}},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "v_alarm",
            "patch": {"rootPatch": {"accent": 1}},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "v_alarm",
            "patch": {"rootPatch": {"shadows": ["bad"]}},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "v_alarm",
            "patch": {"patch": "bad"},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "v_alarm",
            "patch": {"patch": {"missing_prim": {"opacity": 0.5}}},
        },
        {
            "target": "style_variant",
            "style_id": "boiler",
            "variant_id": "v_alarm",
            "patch": {"patch": {"p_flow_lbl": "bad"}},
        },
        {"target": "node", "node_id": "b1", "patch": {"badKey": 1}},
        {"target": "node", "node_id": "b1", "patch": {"w": -10}},
        {"target": "node", "node_id": "b1", "patch": {"rotate": 45}},
        {"target": "node", "node_id": "b1", "patch": {"flipX": "yes"}},
        {"target": "node", "node_id": "b1", "patch": {"labelPos": "bad"}},
        {"target": "node", "node_id": "b1", "patch": {"status": "bad"}},
        {"target": "node", "node_id": "b1", "patch": {"label": 1}},
        {"target": "node", "node_id": "b1", "patch": {"tags": "bad"}},
        {"target": "node", "node_id": "b1", "patch": {"tags": {"k": 1}}},
        {
            "target": "node_prim",
            "node_id": "b999",
            "prim_id": "p_flow_lbl",
            "patch": {"opacity": 0.5},
        },
        {
            "target": "node_prim",
            "node_id": "b1",
            "prim_id": "missing_prim",
            "patch": {"opacity": 0.5},
        },
        {"target": "edge", "edge_id": "missing", "patch": {"label": "x"}},
        {"target": "edge", "edge_id": "pipe-1", "patch": {"badKey": 1}},
        {"target": "edge", "edge_id": "pipe-1", "patch": {"route": "zig"}},
        {"target": "edge", "edge_id": "pipe-1", "patch": {"labelAt": 2}},
        {"target": "edge", "edge_id": "pipe-1", "patch": {"label": 1}},
        {
            "target": "edge",
            "edge_id": "pipe-1",
            "patch": {"waypoints": [{"x": "bad"}]},
        },
        {"target": "canvas", "patch": {"badKey": 1}},
        {"target": "canvas", "patch": {"width": 0}},
        {"target": "canvas", "patch": {"showGrid": "yes"}},
        {"target": "canvas", "patch": {"backgroundFit": "bad"}},
        {"target": "canvas", "patch": {"pattern": "bad"}},
        {"target": "canvas", "patch": {"background": 1}},
    ],
)
def test_dt02_validator_rejects_exhaustive_invalid_patches(
    op: dict[str, Any],
) -> None:
    """验证各目标与图元属性的非法类型和越界取值均被严格拒绝。

    Args: op。
    """
    catalog = load_module_catalog()
    edit = NodeEdit.model_validate(
        {"node_id": uuid.uuid4(), "twin2d_ops": [op]}
    )
    with pytest.raises(ValidationFailed):
        apply_config_edit(
            {"twin2d": _sample_twin2d()}, edit, "twin-2d-view", catalog
        )


def test_dt02_rejects_unknown_node_style_override() -> None:
    """验证设备节点引用未知样式时的单机覆盖返回 unknown_style_id。"""
    catalog = load_module_catalog()
    twin2d = _sample_twin2d()
    twin2d["nodes"][0]["styleId"] = "nonexistent-style"
    bad_node_style = NodeEdit.model_validate(
        {
            "node_id": uuid.uuid4(),
            "twin2d_ops": [
                {
                    "target": "node_prim",
                    "node_id": "b1",
                    "prim_id": "p_flow_lbl",
                    "patch": {"opacity": 0.5},
                }
            ],
        }
    )
    with pytest.raises(ValidationFailed) as exc_info:
        apply_config_edit(
            {"twin2d": twin2d}, bad_node_style, "twin-2d-view", catalog
        )
    assert exc_info.value.details[0].code == "unknown_style_id"

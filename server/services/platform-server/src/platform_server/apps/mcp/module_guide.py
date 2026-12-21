"""提供大屏模块的槽位下标映射规则、补全示例及实时节点绑定行解析。"""

from collections.abc import Mapping, Sequence
from typing import Any, cast

type Document = Mapping[str, Any]

MODULE_SLOT_INDEX_RULES: dict[str, dict[str, object]] = {  # 模块槽位下标规则
    "bar-chart": {
        "configArray": "items",
        "mapping": (
            "barValues[i].value / barValues[i].series 对应 "
            "config_json.items[i]。"
        ),
    },
    "calendar-heat": {
        "configArray": "metrics",
        "mapping": (
            "dayValues[i].series 对应 config_json.metrics[i]（须绑历史序列）。"
        ),
    },
    "data-card": {
        "configArray": "cells",
        "mapping": (
            "cellValues[i].{value,aux,aux2,ratio,state,extra1,extra2,extra3} "
            "对应 config_json.cells[i]；实际消费的子槽由 "
            "config_json.parts[] 决定。"
        ),
    },
    "data-table": {
        "configArray": "rows x columns",
        "mapping": (
            "cellValues[i].c1..c8 的行下标 i 对应 config_json.rows[i]，"
            "子槽名 c1..c8 对应 config_json.columns[] 中声明的列 key。"
        ),
    },
    "gauge-card": {
        "configArray": "items",
        "mapping": (
            "gaugeValues[i].value / gaugeValues[i].aux 对应 "
            "config_json.items[i]。"
        ),
    },
    "geo-map": {
        "configArray": "markers",
        "mapping": "markerValues[i].value 对应 config_json.markers[i]。",
    },
    "info-card": {
        "configArray": "items",
        "mapping": (
            "cardValues[i].value / cardValues[i].aux 对应 "
            "config_json.items[i]。"
        ),
    },
    "info-feed": {
        "configArray": None,
        "mapping": (
            "列表式数组槽 feedValues[0..N-1].{level,text,time}，"
            "索引必须从 0 连续且不允许跳号。"
        ),
    },
    "info-list": {
        "configArray": "items",
        "mapping": (
            "listValues[i].{value,aux,aux2,aux3,status,name,text,time,"
            "extra1,extra2,extra3} 对应 config_json.items[i]。"
        ),
    },
    "pie-chart": {
        "configArray": "slices",
        "mapping": "sliceValues[i].value 对应 config_json.slices[i]。",
    },
    "radar-chart": {
        "configArray": "indicators",
        "mapping": (
            "axisValues[i].value / axisValues[i].compare 对应 "
            "config_json.indicators[i]（至少 3 项才能形成轮廓）。"
        ),
    },
    "trend-chart": {
        "configArray": "series",
        "mapping": (
            "seriesValues[i].series（历史序列）与 seriesValues[i].latest"
            "（实时末值）对应 config_json.series[i]。"
        ),
    },
    "wind-compass": {
        "configArray": None,
        "mapping": (
            "三个独立标量槽：direction（风向角）、speed（风速）、"
            "temperature（气温）。"
        ),
    },
    "twin-2d-view": {
        "configArray": "twin2d.{nodes,edges}",
        "mapping": {
            "nodeValues[i].value": (
                "按 twin2d.nodes[] 顺序摊平每个节点被样式或节点引用且非 "
                "derived 的有效槽位（并非 1:1 对应 nodes[i]；内置样式有效槽见 "
                "advanced.twin2dPresets）。"
            ),
            "nodeStatus[i].status": "按顺序对应 twin2d.nodes[i]。",
            "edgeValues[i].{active,direction,value}": (
                "按顺序对应 twin2d.edges[i]。"
            ),
        },
    },
    "twin-view": {
        "configArray": "twin.*",
        "mapping": {
            "animationValues[i].value": (
                "对应 twin.model.animations.controls[i]。"
            ),
            "modelEffectValues[i].value": (
                "对应完整 twin.model.effect.variables[i]（按原数组下标计数，"
                "含 fixed 项；mode='point' 的项用其原下标 i 绑定）。"
            ),
            "partValues[i].value": (
                "仅计 tint != null 的 twin.parts[] 子序列第 i 项。"
            ),
            "partEffectValues[i].value": (
                "仅计 effect != null 的 twin.parts[] 子序列第 i 项。"
            ),
            "anchorValues[i].value": "按顺序对应 twin.anchors[i]。",
            "panelValues[i].value": (
                "跨 twin.panels[] 顺序摊平的 panel.fields[] 第 i 项。"
            ),
            "arrowValues[i].value": "按顺序对应 twin.arrows[i]。",
            "flowValues[i].{intensity,active}": "按顺序对应 twin.flows[i]。",
            "partFieldValues[i].value": (
                "跨 twin.parts[] 顺序摊平的 part.detail.fields[] 第 i 项。"
            ),
        },
    },
}

FALLBACK_MODULE_EXAMPLES: dict[str, dict[str, Any]] = (
    {  # 补全缺少预览示例的模块
        "category-combo-chart": {
            "config": {
                "categories": "一月\n二月\n三月\n四月",
                "leftUnit": "MWh",
                "rightUnit": "%",
                "series": [
                    {
                        "name": "用电量",
                        "kind": "bar",
                        "axis": "left",
                        "values": "120,138,129,145",
                        "color": "#26c8ef",
                    },
                    {
                        "name": "达标率",
                        "kind": "line",
                        "axis": "right",
                        "values": "92,95,94,97",
                        "color": "#4ade80",
                        "smooth": True,
                    },
                ],
            },
        },
        "clock": {
            "config": {
                "timezone": "Asia/Shanghai",
                "showDate": True,
                "showSeconds": True,
                "fontSize": 22,
                "align": "right",
            },
        },
        "footer": {
            "config": {
                "accent": "var(--accent-primary)",
                "dividerWidth": 1,
                "showDotGrid": False,
                "__container": {"pad": 8},
            },
        },
        "geo-map": {
            "config": {
                "title": "区域站点分布",
                "highlightRegion": "安徽省",
                "focusRegion": True,
                "markers": [
                    {
                        "label": "一号站",
                        "lng": 117.28,
                        "lat": 31.86,
                        "unit": "kW",
                        "precision": 1,
                    }
                ],
            },
            "values": {"markerValues": [{"value": 428.5}]},
        },
        "header": {
            "config": {
                "variant": "horizon",
                "accent": "var(--accent-primary)",
                "deco": "bars",
                "glowLineGlow": True,
                "__container": {"pad": 8},
            },
        },
        "nav-tabs": {
            "config": {
                "items": [
                    {"label": "总览", "emitValue": "overview"},
                    {"label": "能耗", "emitValue": "energy"},
                    {"label": "设备", "emitValue": "device"},
                ],
                "activeIndex": 1,
                "variant": "hud",
                "tone": "primary",
            },
        },
        "report-view": {
            "config": {
                "title": "月度能耗运行报告",
                "templateCode": "energy_monthly",
                "orderBy": "period",
                "refreshSeconds": 60,
                "fitWidth": True,
            },
        },
        "twin-view": {
            "config": {
                "title": "冷站三维孪生",
                "titlePosition": "top-left",
                "showSceneTools": True,
                "showEffectControls": True,
                "navigationMode": "orbit",
            },
        },
    }
)

_SIMPLE_LIST_MODULES: dict[str, tuple[str, str, str, tuple[str, ...]]] = {
    "bar-chart": ("items", "name", "barValues", ("value", "series")),
    "calendar-heat": ("metrics", "name", "dayValues", ("series",)),
    "data-card": (
        "cells",
        "label",
        "cellValues",
        (
            "value",
            "aux",
            "aux2",
            "ratio",
            "state",
            "extra1",
            "extra2",
            "extra3",
        ),
    ),
    "gauge-card": ("items", "label", "gaugeValues", ("value", "aux")),
    "geo-map": ("markers", "label", "markerValues", ("value",)),
    "info-card": ("items", "label", "cardValues", ("value", "aux")),
    "info-list": (
        "items",
        "label",
        "listValues",
        (
            "value",
            "aux",
            "aux2",
            "aux3",
            "status",
            "name",
            "text",
            "time",
            "extra1",
            "extra2",
            "extra3",
        ),
    ),
    "pie-chart": ("slices", "name", "sliceValues", ("value",)),
    "radar-chart": ("indicators", "name", "axisValues", ("value", "compare")),
    "trend-chart": ("series", "name", "seriesValues", ("series", "latest")),
}


def slot_index_rule(module_type: str) -> dict[str, object] | None:
    """返回指定模块的绑定槽下标映射规则。Args: module_type。"""
    return MODULE_SLOT_INDEX_RULES.get(module_type)


def fallback_example(module_type: str) -> dict[str, Any]:
    """返回内置预览为空时的模块补全配置示例。Args: module_type。"""
    return FALLBACK_MODULE_EXAMPLES.get(module_type, {})


def _binding_map(
    bindings: Sequence[Mapping[str, Any]],
) -> dict[str, Mapping[str, Any]]:
    """按 field_key 建立当前节点已存绑定的索引表。Args: bindings。"""
    return {
        str(item["field_key"]): item
        for item in bindings
        if isinstance(item.get("field_key"), str)
    }


def _row_entry(
    slot: str,
    index: int | None,
    sub_slots: Sequence[str],
    label: str,
    bound: Mapping[str, Mapping[str, Any]],
    *,
    entity_id: str = "",
) -> dict[str, object]:
    """构造单条解析后的绑定槽实体行。

    Args: slot, index, sub_slots, label, bound, entity_id。
    """
    keys = (
        [slot]
        if index is None
        else [f"{slot}[{index}].{sub}" for sub in sub_slots]
    )
    bound_keys = {
        key: bound[key].get("source_kind") for key in keys if key in bound
    }
    entry: dict[str, object] = {
        "slot": slot,
        "index": index,
        "entity": label,
        "fieldKeys": keys,
        "bound": bound_keys,
    }
    if entity_id:
        entry["entityId"] = entity_id
    return entry


def _dict_items(raw: object) -> list[dict[str, Any]]:
    """过滤提取列表中的字典项。Args: raw。"""
    if not isinstance(raw, list):
        return []
    return [
        cast(dict[str, Any], item)
        for item in cast(list[object], raw)
        if isinstance(item, dict)
    ]


def _resolve_table_rows(
    config: Document, bound: Mapping[str, Mapping[str, Any]]
) -> list[dict[str, object]]:
    """解析 data-table 的行列绑定映射。Args: config, bound。"""
    rows = _dict_items(config.get("rows"))
    cols = _dict_items(config.get("columns"))
    col_keys = [
        str(col.get("key") or f"c{index + 1}") for index, col in enumerate(cols)
    ] or ["c1"]
    return [
        _row_entry(
            "cellValues",
            index,
            col_keys,
            str(row.get("name") or f"第 {index + 1} 行"),
            bound,
        )
        for index, row in enumerate(rows)
    ]


def _twin_flat_fields(
    parents: Sequence[dict[str, Any]],
    slot_key: str,
    bound: Mapping[str, Mapping[str, Any]],
    *,
    is_part_detail: bool,
) -> list[dict[str, object]]:
    """展开信息牌或部件详情中的嵌套字段绑定行。

    Args: parents, slot_key, bound, is_part_detail。
    """
    rows: list[dict[str, object]] = []
    index = 0
    for parent in parents:
        pid = str(parent.get("id") or "")
        fallback = "部件" if is_part_detail else "信息牌"
        pname = str(parent.get("name") or pid or fallback)
        holder = (
            cast(Document, parent.get("detail") or {})
            if is_part_detail
            else parent
        )
        for fld in _dict_items(holder.get("fields")):
            fkey = str(fld.get("key") or f"f{index}")
            rows.append(
                _row_entry(
                    slot_key,
                    index,
                    ("value",),
                    f"{pname} · {fld.get('label') or fkey}",
                    bound,
                    entity_id=f"{pid}::{fkey}",
                )
            )
            index += 1
    return rows


def _twin_entity_rows(
    items: Sequence[dict[str, Any]],
    slot_key: str,
    bound: Mapping[str, Mapping[str, Any]],
    *,
    prefix: str,
    sub_slots: tuple[str, ...] = ("value",),
) -> list[dict[str, object]]:
    """将简单孪生实体列表转换为绑定行。

    Args: items, slot_key, bound, prefix, sub_slots。
    """
    return [
        _row_entry(
            slot_key,
            index,
            sub_slots,
            str(
                item.get("name")
                or item.get("labelText")
                or item.get("id")
                or f"{prefix} {index + 1}"
            ),
            bound,
            entity_id=str(item.get("id") or ""),
        )
        for index, item in enumerate(items)
    ]


def _twin_model_rows(
    model: Document, bound: Mapping[str, Mapping[str, Any]]
) -> list[dict[str, object]]:
    """解析模型动画与模型特效变量的绑定行。Args: model, bound。"""
    animations = cast(Document, model.get("animations") or {})
    effect = cast(Document, model.get("effect") or {})
    rows: list[dict[str, object]] = []
    for index, ctrl in enumerate(_dict_items(animations.get("controls"))):
        name = str(ctrl.get("name") or ctrl.get("clip") or f"动画 {index + 1}")
        rows.append(
            _row_entry(
                "animationValues",
                index,
                ("value",),
                name,
                bound,
                entity_id=str(ctrl.get("clip") or ""),
            )
        )
    for index, var in enumerate(_dict_items(effect.get("variables"))):
        key = str(var.get("key") or f"var_{index}")
        label = str(var.get("label") or key)
        mode_tag = str(var.get("mode") or "fixed")
        rows.append(
            _row_entry(
                "modelEffectValues",
                index,
                ("value",),
                f"{label} ({mode_tag})",
                bound,
                entity_id=key,
            )
        )
    return rows


def _resolve_twin_rows(
    config: Document, bound: Mapping[str, Mapping[str, Any]]
) -> list[dict[str, object]]:
    """按前端归一化顺序解析 twin-view 9 个槽位的实时实体行。

    Args: config, bound。
    """
    twin = config.get("twin")
    if not isinstance(twin, dict):
        return []
    twin_doc = cast(Document, twin)
    model = cast(Document, twin_doc.get("model") or {})
    parts = _dict_items(twin_doc.get("parts"))
    tinted = [part for part in parts if part.get("tint") is not None]
    effected = [part for part in parts if part.get("effect") is not None]
    return [
        *_twin_model_rows(model, bound),
        *_twin_entity_rows(tinted, "partValues", bound, prefix="部件"),
        *_twin_entity_rows(
            effected, "partEffectValues", bound, prefix="部件效果"
        ),
        *_twin_entity_rows(
            _dict_items(twin_doc.get("anchors")),
            "anchorValues",
            bound,
            prefix="锚点",
        ),
        *_twin_flat_fields(
            _dict_items(twin_doc.get("panels")),
            "panelValues",
            bound,
            is_part_detail=False,
        ),
        *_twin_entity_rows(
            _dict_items(twin_doc.get("arrows")),
            "arrowValues",
            bound,
            prefix="箭头",
        ),
        *_twin_entity_rows(
            _dict_items(twin_doc.get("flows")),
            "flowValues",
            bound,
            prefix="能量流",
            sub_slots=("intensity", "active"),
        ),
        *_twin_flat_fields(
            parts, "partFieldValues", bound, is_part_detail=True
        ),
    ]


def _twin2d_node_value_rows(
    nodes: Sequence[dict[str, Any]],
    style_slots: Mapping[str, list[dict[str, Any]]],
    bound: Mapping[str, Mapping[str, Any]],
) -> list[dict[str, object]]:
    """按节点顺序展开 2D 孪生有效非派生槽位绑定行。

    Args: nodes, style_slots, bound。
    """
    rows: list[dict[str, object]] = []
    val_idx = 0
    for node in nodes:
        nid = str(node.get("id") or "")
        nlabel = str(node.get("label") or nid)
        base_slots = style_slots.get(str(node.get("styleId") or ""), [])
        seen: set[str] = set()
        for slot in (*base_slots, *_dict_items(node.get("slots"))):
            skey = str(slot.get("key") or "")
            if not skey or skey in seen or slot.get("kind") == "derived":
                continue
            seen.add(skey)
            rows.append(
                _row_entry(
                    "nodeValues",
                    val_idx,
                    ("value",),
                    f"{nlabel} · {slot.get('label') or skey}",
                    bound,
                    entity_id=f"{nid}::{skey}",
                )
            )
            val_idx += 1
    return rows


def _resolve_twin2d_rows(
    config: Document,
    bound: Mapping[str, Mapping[str, Any]],
    authoring: Document,
) -> list[dict[str, object]]:
    """解析 twin-2d-view 的节点有效槽、节点状态与连线绑定行。

    Args: config, bound, authoring。
    """
    doc = config.get("twin2d")
    if not isinstance(doc, dict):
        return []
    scene = cast(Document, doc)
    presets = cast(Document, authoring.get("twin2dPresets") or {})
    style_slots: dict[str, list[dict[str, Any]]] = {
        str(style["id"]): _dict_items(style.get("effectiveSlots"))
        for style in _dict_items(presets.get("nodeStyles"))
        if style.get("id")
    }
    for style in _dict_items(scene.get("styles")):
        if style.get("id"):
            style_slots[str(style["id"])] = [
                slot
                for slot in _dict_items(style.get("slots"))
                if slot.get("kind") != "derived"
            ]
    nodes = _dict_items(scene.get("nodes"))
    edges = _dict_items(scene.get("edges"))
    status_rows = [
        _row_entry(
            "nodeStatus",
            index,
            ("status",),
            str(node.get("label") or node.get("id") or f"节点 {index + 1}"),
            bound,
            entity_id=str(node.get("id") or ""),
        )
        for index, node in enumerate(nodes)
    ]
    edge_rows = [
        _row_entry(
            "edgeValues",
            index,
            ("active", "direction", "value"),
            (
                f"{cast(Document, edge.get('from') or {}).get('nodeId', '')}"
                f" → {cast(Document, edge.get('to') or {}).get('nodeId', '')}"
            ).strip(" →")
            or str(edge.get("id") or f"连线 {index + 1}"),
            bound,
            entity_id=str(edge.get("id") or ""),
        )
        for index, edge in enumerate(edges)
    ]
    return [
        *_twin2d_node_value_rows(nodes, style_slots, bound),
        *status_rows,
        *edge_rows,
    ]


def resolve_binding_rows(
    module_type: str,
    config: Document,
    bindings: Sequence[Mapping[str, Any]],
    authoring: Document,
) -> list[dict[str, object]]:
    """根据节点当前配置解析每个可绑定槽位与配置实体的对应表。

    Args: module_type, config, bindings, authoring。
    """
    bound = _binding_map(bindings)
    if module_type == "wind-compass":
        return [
            _row_entry(slot, None, (), title, bound)
            for slot, title in (
                ("direction", "风向 (°)"),
                ("speed", "风速 (m/s)"),
                ("temperature", "气温 (°C)"),
            )
        ]
    if module_type == "data-table":
        return _resolve_table_rows(config, bound)
    if module_type == "twin-view":
        return _resolve_twin_rows(config, bound)
    if module_type == "twin-2d-view":
        return _resolve_twin2d_rows(config, bound, authoring)
    if simple := _SIMPLE_LIST_MODULES.get(module_type):
        cfg_key, label_key, slot_key, sub_slots = simple
        return [
            _row_entry(
                slot_key,
                index,
                sub_slots,
                str(
                    item.get(label_key)
                    or item.get("name")
                    or item.get("label")
                    or f"第 {index + 1} 项"
                ),
                bound,
            )
            for index, item in enumerate(_dict_items(config.get(cfg_key)))
        ]
    return []

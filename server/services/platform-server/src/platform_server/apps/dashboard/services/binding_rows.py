"""解析 2D 与 3D 孪生配置中的受管数组绑定行与内置样式有效槽。"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, cast

type Document = Mapping[str, Any]

_MAX_EXPR_DEPTH = 16  # 2D 派生槽表达式最大递归深度
TWIN2D_MANAGED_SLOTS: dict[str, tuple[str, ...]] = {  # 2D 受管数组绑定槽
    "nodeValues": ("value",),
    "nodeStatus": ("status",),
    "edgeValues": ("active", "direction", "value"),
}
TWIN3D_MANAGED_SLOTS: dict[str, tuple[str, ...]] = {  # 3D 受管数组绑定槽
    "animationValues": ("value",),
    "modelEffectValues": ("value",),
    "partValues": ("value",),
    "partEffectValues": ("value",),
    "anchorValues": ("value",),
    "panelValues": ("value",),
    "arrowValues": ("value",),
    "flowValues": ("intensity", "active"),
    "partFieldValues": ("value",),
}


@dataclass(frozen=True)
class EntitySlotRow:
    """表示单个数组绑定行及其稳定实体标识。"""

    slot_key: str
    index: int
    entity_id: str
    entity_slot: str
    label: str
    sub_slots: tuple[str, ...]


@dataclass(frozen=True)
class UnknownStyleRef:
    """记录 2D 节点引用的未定义样式标识。"""

    node_index: int
    node_id: str
    style_id: str


@dataclass(frozen=True)
class RowTable:
    """封装解析后的有序绑定行列表及未识别样式引用。"""

    rows: tuple[EntitySlotRow, ...]
    unknown_styles: tuple[UnknownStyleRef, ...] = ()


@lru_cache(maxsize=1)
def builtin_twin2d_style_slots() -> dict[str, tuple[dict[str, Any], ...]]:
    """读取内置 2D 节点样式的预置有效槽清单。"""
    specs_path = (
        Path(__file__).resolve().parents[2] / "mcp" / "authoring_specs.json"
    )
    raw = json.loads(specs_path.read_text(encoding="utf-8"))
    return extract_builtin_style_slots(raw)


def extract_builtin_style_slots(
    authoring: Document,
) -> dict[str, tuple[dict[str, Any], ...]]:
    """从创作规格文档中提取内置 2D 节点样式的有效槽表。

    Args: authoring。
    """
    presets = cast(Document, authoring.get("twin2dPresets") or {})
    return {
        str(style["id"]): tuple(_dict_items(style.get("effectiveSlots")))
        for style in _dict_items(presets.get("nodeStyles"))
        if style.get("id")
    }


def _dict_items(raw: object) -> list[dict[str, Any]]:
    """提取列表中的字典元素并过滤非对象项。Args: raw。"""
    if not isinstance(raw, list):
        return []
    return [
        cast(dict[str, Any], item)
        for item in cast(list[object], raw)
        if isinstance(item, dict)
    ]


def _walk_prims(prims: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """深度优先展平 2D 样式或节点的图元树。Args: prims。"""
    out: list[dict[str, Any]] = []
    for prim in prims:
        out.append(prim)
        if prim.get("kind") == "box":
            out.extend(_walk_prims(_dict_items(prim.get("children"))))
    return out


def _cond_slot_refs(cond: object) -> set[str]:
    """收集单个 2D 条件表达式引用的槽位键集合。Args: cond。"""
    if not isinstance(cond, dict):
        return set()
    typed = cast(Document, cond)
    kind = typed.get("kind")
    if kind == "slot" and isinstance(typed.get("slot"), str):
        return {str(typed["slot"])}
    if kind == "has" and isinstance(typed.get("slots"), list):
        return {
            str(item)
            for item in cast(list[object], typed["slots"])
            if isinstance(item, str)
        }
    if kind == "not":
        return _cond_slot_refs(typed.get("of"))
    return set()


def _expr_slot_refs(expr: object, depth: int = 0) -> set[str]:
    """收集 2D 派生槽位表达式引用的槽位键集合。Args: expr, depth。"""
    if depth >= _MAX_EXPR_DEPTH or not isinstance(expr, dict):
        return set()
    typed = cast(Document, expr)
    kind = typed.get("kind")
    if kind == "slot" and isinstance(typed.get("slot"), str):
        return {str(typed["slot"])}
    if kind == "ratio":
        return _expr_slot_refs(typed.get("num"), depth + 1) | _expr_slot_refs(
            typed.get("den"), depth + 1
        )
    if kind == "scale":
        return _expr_slot_refs(typed.get("of"), depth + 1)
    if kind in {"first", "sum", "join"} and isinstance(typed.get("of"), list):
        refs: set[str] = set()
        for item in cast(list[object], typed["of"]):
            refs |= _expr_slot_refs(item, depth + 1)
        return refs
    return set()


def _prim_slot_refs(prim: Document) -> set[str]:
    """提取单个 2D 图元条件与文本来源引用的槽位键集合。Args: prim。"""
    refs = _cond_slot_refs(prim.get("when"))
    if prim.get("kind") == "txt":
        src = prim.get("src")
        if (
            isinstance(src, dict)
            and cast(Document, src).get("kind") == "slot"
            and isinstance(cast(Document, src).get("slot"), str)
        ):
            refs.add(str(cast(Document, src)["slot"]))
    return refs


def _patch_table_slot_refs(table: object) -> set[str]:
    """提取 2D 补丁表引用的全部槽位键集合。Args: table。"""
    if not isinstance(table, dict):
        return set()
    refs: set[str] = set()
    for patch in cast(Document, table).values():
        if not isinstance(patch, dict):
            continue
        typed = cast(Document, patch)
        refs |= _cond_slot_refs(typed.get("when"))
        src = typed.get("src")
        if (
            isinstance(src, dict)
            and cast(Document, src).get("kind") == "slot"
            and isinstance(cast(Document, src).get("slot"), str)
        ):
            refs.add(str(cast(Document, src)["slot"]))
    return refs


def _referenced_slots_in_scope(
    prims: Sequence[dict[str, Any]],
    slots: Sequence[dict[str, Any]],
    variants: Sequence[dict[str, Any]],
    patch: object,
) -> set[str]:
    """收集 2D 样式或节点作用域内全部静态引用的槽位键。

    Args: prims, slots, variants, patch。
    """
    refs: set[str] = set()
    for prim in _walk_prims(prims):
        refs |= _prim_slot_refs(prim)
    for slot in slots:
        refs |= _expr_slot_refs(slot.get("expr"))
    for variant in variants:
        refs |= _cond_slot_refs(variant.get("when"))
        refs |= _patch_table_slot_refs(variant.get("patch"))
    refs |= _patch_table_slot_refs(patch)
    return refs


def _unique_slots(slots: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """按槽位键去重并保持首次出现顺序。Args: slots。"""
    seen: set[str] = set()
    unique: list[dict[str, Any]] = []
    for slot in slots:
        key = str(slot.get("key") or "")
        if not key or key in seen:
            continue
        seen.add(key)
        unique.append(slot)
    return unique


def _effective_slots_for_node(
    node: Document,
    custom_styles: Mapping[str, dict[str, Any]],
    builtin_slots: Mapping[str, Sequence[dict[str, Any]]],
) -> tuple[list[dict[str, Any]], bool]:
    """按前端同口径解析单个 2D 节点的有效非派生槽位列表。

    Args: node, custom_styles, builtin_slots。
    """
    style_id = str(node.get("styleId") or "")
    node_slots = _dict_items(node.get("slots"))
    node_layers = _dict_items(node.get("layers"))
    node_patch = node.get("patch")
    if style_id in custom_styles:
        style = custom_styles[style_id]
        available = _unique_slots(
            [*_dict_items(style.get("slots")), *node_slots]
        )
        used = _referenced_slots_in_scope(
            _dict_items(style.get("prims")),
            available,
            _dict_items(style.get("variants")),
            {},
        ) | _referenced_slots_in_scope(node_layers, [], [], node_patch)
        return (
            [
                slot
                for slot in available
                if slot.get("kind") != "derived"
                and str(slot.get("key") or "") in used
            ],
            True,
        )
    if style_id in builtin_slots:
        base = list(builtin_slots[style_id])
        if not node_slots:
            return base, True
        available = _unique_slots([*base, *node_slots])
        base_keys = {str(slot.get("key") or "") for slot in base}
        node_used = _referenced_slots_in_scope(
            node_layers, available, [], node_patch
        )
        return (
            [
                slot
                for slot in available
                if slot.get("kind") != "derived"
                and (
                    str(slot.get("key") or "") in base_keys
                    or str(slot.get("key") or "") in node_used
                )
            ],
            True,
        )
    return [], False


def resolve_twin2d_binding_rows(
    scene: Document,
    *,
    builtin_slots: Mapping[str, Sequence[dict[str, Any]]] | None = None,
) -> RowTable:
    """按文档顺序解析 2D 孪生的全部受管数组绑定行。

    Args: scene, builtin_slots。
    """
    presets = (
        builtin_twin2d_style_slots() if builtin_slots is None else builtin_slots
    )
    custom_styles = {
        str(style["id"]): style
        for style in _dict_items(scene.get("styles"))
        if style.get("id")
    }
    nodes = _dict_items(scene.get("nodes"))
    edges = _dict_items(scene.get("edges"))
    value_rows: list[EntitySlotRow] = []
    status_rows: list[EntitySlotRow] = []
    unknown: list[UnknownStyleRef] = []
    node_labels: dict[str, str] = {}
    for index, node in enumerate(nodes):
        nid = str(node.get("id") or "")
        nlabel = str(node.get("label") or nid or f"节点 {index + 1}")
        if nid and nid not in node_labels:
            node_labels[nid] = nlabel
        effective, is_known = _effective_slots_for_node(
            node, custom_styles, presets
        )
        if not is_known:
            unknown.append(
                UnknownStyleRef(
                    node_index=index,
                    node_id=nid,
                    style_id=str(node.get("styleId") or ""),
                )
            )
        for slot in effective:
            skey = str(slot.get("key") or "")
            value_rows.append(
                EntitySlotRow(
                    slot_key="nodeValues",
                    index=len(value_rows),
                    entity_id=nid,
                    entity_slot=skey,
                    label=f"{nlabel} · {slot.get('label') or skey}",
                    sub_slots=TWIN2D_MANAGED_SLOTS["nodeValues"],
                )
            )
        status_rows.append(
            EntitySlotRow(
                slot_key="nodeStatus",
                index=index,
                entity_id=nid,
                entity_slot="",
                label=nlabel,
                sub_slots=TWIN2D_MANAGED_SLOTS["nodeStatus"],
            )
        )
    edge_rows = _twin2d_edge_rows(edges, node_labels)
    return RowTable(
        rows=(*value_rows, *status_rows, *edge_rows),
        unknown_styles=tuple(unknown),
    )


def _twin2d_edge_rows(
    edges: Sequence[dict[str, Any]], node_labels: Mapping[str, str]
) -> list[EntitySlotRow]:
    """构建 2D 连线对应的数组绑定行列表。Args: edges, node_labels。"""
    rows: list[EntitySlotRow] = []
    for index, edge in enumerate(edges):
        eid = str(edge.get("id") or "")
        src_id = str(cast(Document, edge.get("from") or {}).get("nodeId") or "")
        dst_id = str(cast(Document, edge.get("to") or {}).get("nodeId") or "")
        src_name = node_labels.get(src_id, src_id)
        dst_name = node_labels.get(dst_id, dst_id)
        label = (
            f"{src_name} → {dst_name}".strip(" →") or eid or f"连线 {index + 1}"
        )
        rows.append(
            EntitySlotRow(
                slot_key="edgeValues",
                index=index,
                entity_id=eid,
                entity_slot="",
                label=label,
                sub_slots=TWIN2D_MANAGED_SLOTS["edgeValues"],
            )
        )
    return rows


def _twin3d_entity_rows(
    items: Sequence[dict[str, Any]],
    slot_key: str,
    *,
    id_field: str = "id",
    prefix: str,
) -> list[EntitySlotRow]:
    """构建 3D 单层实体数组的绑定行列表。

    Args: items, slot_key, id_field, prefix。
    """
    sub_slots = TWIN3D_MANAGED_SLOTS[slot_key]
    rows: list[EntitySlotRow] = []
    for index, item in enumerate(items):
        eid = str(item.get(id_field) or "")
        label = str(
            item.get("name")
            or item.get("label")
            or item.get("labelText")
            or eid
            or f"{prefix} {index + 1}"
        )
        rows.append(
            EntitySlotRow(
                slot_key=slot_key,
                index=index,
                entity_id=eid,
                entity_slot="",
                label=label,
                sub_slots=sub_slots,
            )
        )
    return rows


def _twin3d_flat_field_rows(
    parents: Sequence[dict[str, Any]],
    slot_key: str,
    *,
    is_part_detail: bool,
) -> list[EntitySlotRow]:
    """展开 3D 信息牌或部件详情字段的数组绑定行。

    Args: parents, slot_key, is_part_detail。
    """
    rows: list[EntitySlotRow] = []
    sub_slots = TWIN3D_MANAGED_SLOTS[slot_key]
    fallback = "部件" if is_part_detail else "信息牌"
    for parent in parents:
        pid = str(parent.get("id") or "")
        pname = str(parent.get("name") or pid or fallback)
        holder = (
            cast(Document, parent.get("detail") or {})
            if is_part_detail
            else parent
        )
        for fld in _dict_items(holder.get("fields")):
            fkey = str(fld.get("key") or "")
            entity_id = f"{pid}::{fkey}" if pid and fkey else ""
            rows.append(
                EntitySlotRow(
                    slot_key=slot_key,
                    index=len(rows),
                    entity_id=entity_id,
                    entity_slot="",
                    label=f"{pname} · {fld.get('label') or fkey}",
                    sub_slots=sub_slots,
                )
            )
    return rows


def resolve_twin3d_binding_rows(twin: Document) -> RowTable:
    """按前端同口径解析 3D 孪生 9 个受管数组槽的有序绑定行。Args: twin。"""
    model = cast(Document, twin.get("model") or {})
    animations = cast(Document, model.get("animations") or {})
    effect = cast(Document, model.get("effect") or {})
    parts = _dict_items(twin.get("parts"))
    tinted = [part for part in parts if part.get("tint") is not None]
    effected = [part for part in parts if part.get("effect") is not None]
    rows = (
        *_twin3d_entity_rows(
            _dict_items(animations.get("controls")),
            "animationValues",
            id_field="clip",
            prefix="动画",
        ),
        *_twin3d_entity_rows(
            _dict_items(effect.get("variables")),
            "modelEffectValues",
            id_field="key",
            prefix="特效变量",
        ),
        *_twin3d_entity_rows(tinted, "partValues", prefix="部件"),
        *_twin3d_entity_rows(effected, "partEffectValues", prefix="部件效果"),
        *_twin3d_entity_rows(
            _dict_items(twin.get("anchors")), "anchorValues", prefix="锚点"
        ),
        *_twin3d_flat_field_rows(
            _dict_items(twin.get("panels")),
            "panelValues",
            is_part_detail=False,
        ),
        *_twin3d_entity_rows(
            _dict_items(twin.get("arrows")), "arrowValues", prefix="箭头"
        ),
        *_twin3d_entity_rows(
            _dict_items(twin.get("flows")), "flowValues", prefix="能量流"
        ),
        *_twin3d_flat_field_rows(parts, "partFieldValues", is_part_detail=True),
    )
    return RowTable(rows=rows)

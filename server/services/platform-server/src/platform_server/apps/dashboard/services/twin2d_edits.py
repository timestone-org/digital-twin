"""按稳定标识局部校验与修改 2D 孪生样式、设备实例、图元、变体与连线。"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from copy import deepcopy
from typing import Any, cast

from lib.errors import FieldError, ValidationFailed
from platform_server.apps.dashboard.schemas.node_edits import Twin2dEditOp
from platform_server.apps.dashboard.services.binding_remap import (
    builtin_twin2d_style_slots,
)
from platform_server.apps.dashboard.services.twin2d_validators import (
    FORBIDDEN_KEYS,
    STATUSES,
    fail_twin2d,
    finite_float,
    merge_prim_patch,
    validate_condition,
    validate_size,
)

_NODE_ROTATIONS = frozenset({0, 90, 180, 270})  # 合法节点旋转角度
_LABEL_POS = frozenset(  # 合法节点标签位置枚举
    {"none", "top", "bottom", "left", "right", "center"}
)
_BADGE_SHAPES = frozenset({"pill", "rect", "dot"})  # 合法徽标形状枚举
_OUTLINE_KINDS = frozenset(  # 合法外轮廓形状枚举
    {"rect", "roundrect", "circle", "ellipse", "diamond", "hex"}
)
_EDGE_ROUTES = frozenset({"straight", "ortho", "curve"})  # 合法连线走线枚举
_BG_FITS = frozenset({"cover", "contain", "stretch", "tile"})  # 画布背景适配
_PATTERNS = frozenset({"none", "dots", "grid", "cross"})  # 画布底纹类型
_ROOT_PATCH_KEYS = frozenset(  # 变体节点根覆盖允许键
    {"lift", "scale", "shadows", "borderColor", "z", "accent"}
)
_STYLE_KEYS = frozenset(  # 节点样式允许修改的顶层属性
    {"name", "category", "accent", "defaultStatus", "size", "outline"}
)
_VARIANT_KEYS = frozenset({"when", "rootPatch", "patch"})  # 变体可编辑键
_NODE_KEYS = frozenset(  # 设备节点实例允许修改的顶层属性
    {
        "x",
        "y",
        "w",
        "h",
        "rotate",
        "flipX",
        "flipY",
        "label",
        "labelPos",
        "status",
        "accent",
        "badge",
        "badgeColor",
        "badgeShape",
        "tags",
    }
)
_EDGE_KEYS = frozenset(  # 连线实例允许修改的顶层属性
    {"styleId", "route", "accent", "label", "labelAt", "waypoints"}
)
_CANVAS_KEYS = frozenset(  # 画布允许修改的属性
    {
        "width",
        "height",
        "grid",
        "showGrid",
        "background",
        "backgroundFit",
        "pattern",
        "patternColor",
        "patternGap",
        "patternWidth",
    }
)
_NODE_ENUM_FIELDS: dict[str, tuple[frozenset[str], str]] = {  # 设备枚举字段表
    "labelPos": (_LABEL_POS, "labelPos 取值不合法"),
    "badgeShape": (_BADGE_SHAPES, "badgeShape 取值不合法"),
}
_NODE_STR_FIELDS = frozenset({"label", "accent", "badge", "badgeColor"})  # 文本


def _dict_list(raw: object) -> list[dict[str, Any]]:
    """提取列表中的全部字典元素。Args: raw。"""
    if not isinstance(raw, list):
        return []
    return [
        cast(dict[str, Any], item)
        for item in cast(list[object], raw)
        if isinstance(item, dict)
    ]


def _find_by_id(
    items: Sequence[dict[str, Any]], target_id: str
) -> dict[str, Any] | None:
    """在实体列表中按稳定标识查找对象。Args: items, target_id。"""
    for item in items:
        if item.get("id") == target_id:
            return item
    return None


def _find_prim(
    prims: Sequence[dict[str, Any]], prim_id: str
) -> dict[str, Any] | None:
    """在图元树中深度优先查找指定标识的图元对象。Args: prims, prim_id。"""
    for prim in prims:
        if prim.get("id") == prim_id:
            return prim
        if prim.get("kind") == "box":
            hit = _find_prim(_dict_list(prim.get("children")), prim_id)
            if hit is not None:
                return hit
    return None


def _collect_prim_kinds(prims: Sequence[dict[str, Any]]) -> dict[str, str]:
    """收集图元树中全部图元标识到图元类型的映射。Args: prims。"""
    found: dict[str, str] = {}
    for prim in prims:
        pid = prim.get("id")
        kind = prim.get("kind")
        if isinstance(pid, str) and isinstance(kind, str):
            found[pid] = kind
        if kind == "box":
            found.update(_collect_prim_kinds(_dict_list(prim.get("children"))))
    return found


def _affected_nodes_by_style(
    scene: Mapping[str, Any], style_id: str
) -> list[dict[str, str]]:
    """列出当前 2D 文档中引用指定共享样式的全部设备节点摘要。

    Args: scene, style_id。
    """
    return [
        {
            "id": str(node.get("id") or ""),
            "label": str(node.get("label") or node.get("id") or ""),
        }
        for node in _dict_list(scene.get("nodes"))
        if node.get("styleId") == style_id
    ]


def _require_style(
    scene: dict[str, Any], style_id: str, path: str
) -> dict[str, Any]:
    """查找文档中的自定义 2D 样式，缺失时区分内置预置与未知标识报错。

    Args: scene, style_id, path。
    """
    style = _find_by_id(_dict_list(scene.get("styles")), style_id)
    if style is not None:
        return style
    if style_id in builtin_twin2d_style_slots():
        raise ValidationFailed(
            "2D 孪生局部修改不符合契约",
            details=(
                FieldError(
                    field=path,
                    code="builtin_style_readonly",
                    message=(
                        f"样式 {style_id} 为内置预置，未保存在 "
                        "twin2d.styles 中；单台设备覆盖请用 target='node_prim'"
                    ),
                ),
            ),
        )
    raise ValidationFailed(
        "2D 孪生局部修改不符合契约",
        details=(
            FieldError(
                field=path,
                code="unknown_style_id",
                message=f"找不到 2D 样式：{style_id}",
            ),
        ),
    )


def _apply_style_field(
    style: dict[str, Any], key: str, value: object, path: str
) -> None:
    """校验并写入共享样式的单个顶层属性。Args: style, key, value, path。"""
    if key in {"name", "category", "accent"}:
        if not isinstance(value, str):
            fail_twin2d(path, "invalid_edit", "需要字符串")
        style[key] = value
        return
    if key == "defaultStatus":
        if not isinstance(value, str) or value not in STATUSES:
            fail_twin2d(path, "invalid_edit", "状态无效")
        style[key] = value
        return
    if key == "size":
        merged = validate_size(value, path, is_strict_px=True)
        prev = style.get("size")
        style["size"] = (
            {**cast(dict[str, Any], prev), **deepcopy(merged)}
            if isinstance(prev, dict)
            else deepcopy(merged)
        )
        return
    if key == "outline":
        if not isinstance(value, dict):
            fail_twin2d(path, "invalid_edit", "outline 须为对象")
        typed = cast(dict[str, Any], value)
        if "kind" in typed and typed["kind"] not in _OUTLINE_KINDS:
            fail_twin2d(f"{path}.kind", "invalid_edit", "轮廓无效")
        if "r" in typed:
            radius = finite_float(typed["r"])
            if radius is None or radius < 0:
                fail_twin2d(f"{path}.r", "invalid_edit", "圆角须非负")
        prev = style.get("outline")
        style["outline"] = (
            {**cast(dict[str, Any], prev), **deepcopy(typed)}
            if isinstance(prev, dict)
            else deepcopy(typed)
        )


def _apply_style_op(
    scene: dict[str, Any], op: Twin2dEditOp, path: str
) -> dict[str, object]:
    """应用共享样式顶层属性局部修改并返回受影响设备清单。

    Args: scene, op, path。
    """
    style_id = str(op.style_id)
    style = _require_style(scene, style_id, f"{path}.style_id")
    for key, value in op.patch.items():
        if key in FORBIDDEN_KEYS or key not in _STYLE_KEYS:
            fail_twin2d(
                f"{path}.patch.{key}", "invalid_edit", f"样式不支持修改 {key}"
            )
        _apply_style_field(style, key, value, f"{path}.patch.{key}")
    affected = _affected_nodes_by_style(scene, style_id)
    return {
        "scope": "shared_style",
        "target": "style",
        "style_id": style_id,
        "affected_node_count": len(affected),
        "affected_nodes": affected,
    }


def _apply_style_prim_op(
    scene: dict[str, Any], op: Twin2dEditOp, path: str
) -> dict[str, object]:
    """应用共享样式内部指定图元的局部修改并返回受影响设备清单。

    Args: scene, op, path。
    """
    style_id = str(op.style_id)
    prim_id = str(op.prim_id)
    style = _require_style(scene, style_id, f"{path}.style_id")
    prim = _find_prim(_dict_list(style.get("prims")), prim_id)
    if prim is None:
        fail_twin2d(
            f"{path}.prim_id",
            "unknown_prim_id",
            f"样式 {style_id} 中找不到图元：{prim_id}",
        )
    prim_kind = prim.get("kind") if isinstance(prim.get("kind"), str) else None
    merge_prim_patch(
        prim, op.patch, prim_kind, f"{path}.patch", allow_clear_null=False
    )
    affected = _affected_nodes_by_style(scene, style_id)
    return {
        "scope": "shared_style",
        "target": "style_prim",
        "style_id": style_id,
        "prim_id": prim_id,
        "affected_node_count": len(affected),
        "affected_nodes": affected,
    }


def _merge_root_patch(
    variant: dict[str, Any], value: object, path: str
) -> None:
    """校验并合并状态变体的节点根覆盖补丁。Args: variant, value, path。"""
    if not isinstance(value, dict):
        fail_twin2d(path, "invalid_edit", "rootPatch 必须为对象")
    current = dict(cast(dict[str, Any], variant.get("rootPatch") or {}))
    for key, item in cast(dict[str, Any], value).items():
        if key not in _ROOT_PATCH_KEYS:
            fail_twin2d(f"{path}.{key}", "invalid_edit", f"rootPatch 禁 {key}")
        if item is None:
            current.pop(key, None)
            continue
        if key in {"lift", "scale", "z"} and finite_float(item) is None:
            fail_twin2d(f"{path}.{key}", "invalid_edit", "需要有限数值")
        if key in {"borderColor", "accent"} and not isinstance(item, str):
            fail_twin2d(f"{path}.{key}", "invalid_edit", "需要字符串")
        if key == "shadows":
            entries = (
                cast(list[object], item) if isinstance(item, list) else None
            )
            if entries is None or not all(
                isinstance(entry, dict) for entry in entries
            ):
                fail_twin2d(f"{path}.shadows", "invalid_edit", "须对象数组")
        current[key] = deepcopy(cast(object, item))
    variant["rootPatch"] = current


def _merge_variant_prim_patches(
    variant: dict[str, Any],
    value: object,
    prim_kinds: Mapping[str, str],
    path: str,
) -> None:
    """校验并合并状态变体的按图元标识补丁表。

    Args: variant, value, prim_kinds, path。
    """
    if not isinstance(value, dict):
        fail_twin2d(path, "invalid_edit", "变体 patch 必须为对象")
    table = dict(cast(dict[str, Any], variant.get("patch") or {}))
    for prim_id, prim_patch in cast(dict[str, Any], value).items():
        if prim_id not in prim_kinds:
            fail_twin2d(
                f"{path}.{prim_id}", "unknown_prim_id", f"找不到图元：{prim_id}"
            )
        if prim_patch is None:
            table.pop(prim_id, None)
            continue
        if not isinstance(prim_patch, dict):
            fail_twin2d(
                f"{path}.{prim_id}", "invalid_edit", "图元补丁须为对象或 null"
            )
        merged = dict(cast(dict[str, Any], table.get(prim_id) or {}))
        merge_prim_patch(
            merged,
            cast(dict[str, Any], prim_patch),
            prim_kinds[prim_id],
            f"{path}.{prim_id}",
            allow_clear_null=True,
        )
        table[prim_id] = merged
    variant["patch"] = table


def _apply_style_variant_op(
    scene: dict[str, Any], op: Twin2dEditOp, path: str
) -> dict[str, object]:
    """应用共享样式状态变体的局部修改并返回受影响设备清单。

    Args: scene, op, path。
    """
    style_id = str(op.style_id)
    variant_id = str(op.variant_id)
    style = _require_style(scene, style_id, f"{path}.style_id")
    variant = _find_by_id(_dict_list(style.get("variants")), variant_id)
    if variant is None:
        fail_twin2d(
            f"{path}.variant_id",
            "unknown_variant_id",
            f"样式 {style_id} 中找不到变体：{variant_id}",
        )
    prim_kinds = _collect_prim_kinds(_dict_list(style.get("prims")))
    for node in _dict_list(scene.get("nodes")):
        if node.get("styleId") == style_id:
            prim_kinds.update(
                _collect_prim_kinds(_dict_list(node.get("layers")))
            )
    for key, value in op.patch.items():
        if key in FORBIDDEN_KEYS or key not in _VARIANT_KEYS:
            fail_twin2d(
                f"{path}.patch.{key}", "invalid_edit", f"变体不支持修改 {key}"
            )
        if key == "when":
            if value is None:
                fail_twin2d(f"{path}.patch.when", "invalid_edit", "条件禁为空")
            validate_condition(value, f"{path}.patch.when")
            variant["when"] = deepcopy(value)
        elif key == "rootPatch":
            _merge_root_patch(variant, value, f"{path}.patch.rootPatch")
        elif key == "patch":
            _merge_variant_prim_patches(
                variant, value, prim_kinds, f"{path}.patch.patch"
            )
    affected = _affected_nodes_by_style(scene, style_id)
    return {
        "scope": "shared_style",
        "target": "style_variant",
        "style_id": style_id,
        "variant_id": variant_id,
        "affected_node_count": len(affected),
        "affected_nodes": affected,
    }


def _merge_node_tags(node: dict[str, Any], value: object, path: str) -> None:
    """校验并合并单台设备的自定义标签映射。Args: node, value, path。"""
    if not isinstance(value, dict):
        fail_twin2d(path, "invalid_edit", "tags 必须为对象")
    tags = dict(cast(dict[str, Any], node.get("tags") or {}))
    for tkey, tval in cast(dict[str, Any], value).items():
        if tval is None:
            tags.pop(tkey, None)
        elif isinstance(tval, str):
            tags[tkey] = tval
        else:
            fail_twin2d(f"{path}.{tkey}", "invalid_edit", "标签须为字符或 null")
    node["tags"] = tags


def _apply_node_geometry_field(
    node: dict[str, Any], key: str, value: object, path: str
) -> bool:
    """校验并写入设备的坐标、尺寸、旋转与翻转字段。

    Args: node, key, value, path。
    """
    if key in {"x", "y", "w", "h"}:
        number = finite_float(value)
        if number is None or (key in {"w", "h"} and number < 0):
            fail_twin2d(path, "invalid_edit", "需要合法有限坐标或尺寸")
        node[key] = value
        return True
    if key == "rotate":
        if isinstance(value, bool) or value not in _NODE_ROTATIONS:
            fail_twin2d(path, "invalid_edit", "rotate 须为 0/90/180/270")
        node[key] = value
        return True
    if key in {"flipX", "flipY"}:
        if not isinstance(value, bool):
            fail_twin2d(path, "invalid_edit", "需要布尔值")
        node[key] = value
        return True
    return False


def _apply_node_field(
    node: dict[str, Any], key: str, value: object, path: str
) -> None:
    """校验并写入单台设备实例的单个属性。Args: node, key, value, path。"""
    if _apply_node_geometry_field(node, key, value, path):
        return
    if key in _NODE_ENUM_FIELDS:
        allowed, msg = _NODE_ENUM_FIELDS[key]
        if not isinstance(value, str) or value not in allowed:
            fail_twin2d(path, "invalid_edit", msg)
        node[key] = value
    elif key == "status":
        if not isinstance(value, str) or (
            value != "" and value not in STATUSES
        ):
            fail_twin2d(path, "invalid_edit", "status 取值不合法")
        node[key] = value
    elif key in _NODE_STR_FIELDS:
        if not isinstance(value, str):
            fail_twin2d(path, "invalid_edit", "需要字符串")
        node[key] = value
    elif key == "tags":
        _merge_node_tags(node, value, path)


def _apply_node_op(
    scene: dict[str, Any], op: Twin2dEditOp, path: str
) -> dict[str, object]:
    """应用单台 2D 设备实例的属性局部修改。Args: scene, op, path。"""
    node_id = str(op.node_id)
    node = _find_by_id(_dict_list(scene.get("nodes")), node_id)
    if node is None:
        fail_twin2d(
            f"{path}.node_id", "unknown_node_id", f"找不到 2D 设备：{node_id}"
        )
    for key, value in op.patch.items():
        if key in FORBIDDEN_KEYS or key not in _NODE_KEYS:
            fail_twin2d(
                f"{path}.patch.{key}", "invalid_edit", f"设备不支持修改 {key}"
            )
        _apply_node_field(node, key, value, f"{path}.patch.{key}")
    label = str(node.get("label") or node_id)
    return {
        "scope": "single_node",
        "target": "node",
        "node_id": node_id,
        "affected_node_count": 1,
        "affected_nodes": [{"id": node_id, "label": label}],
    }


def _apply_node_prim_op(
    scene: dict[str, Any], op: Twin2dEditOp, path: str
) -> dict[str, object]:
    """在单台设备上应用图元覆盖而不污染共享样式。Args: scene, op, path。"""
    node_id = str(op.node_id)
    prim_id = str(op.prim_id)
    node = _find_by_id(_dict_list(scene.get("nodes")), node_id)
    if node is None:
        fail_twin2d(
            f"{path}.node_id", "unknown_node_id", f"找不到 2D 设备：{node_id}"
        )
    layer_prim = _find_prim(_dict_list(node.get("layers")), prim_id)
    if layer_prim is not None:
        kind = (
            layer_prim.get("kind")
            if isinstance(layer_prim.get("kind"), str)
            else None
        )
        merge_prim_patch(
            layer_prim, op.patch, kind, f"{path}.patch", allow_clear_null=False
        )
    else:
        style_id = str(node.get("styleId") or "")
        style = _find_by_id(_dict_list(scene.get("styles")), style_id)
        prim_kind: str | None = None
        if style is not None:
            style_prim = _find_prim(_dict_list(style.get("prims")), prim_id)
            if style_prim is None:
                fail_twin2d(
                    f"{path}.prim_id",
                    "unknown_prim_id",
                    (
                        f"设备 {node_id} 所属样式 {style_id} "
                        f"中找不到图元：{prim_id}"
                    ),
                )
            raw_kind = style_prim.get("kind")
            prim_kind = raw_kind if isinstance(raw_kind, str) else None
        elif style_id not in builtin_twin2d_style_slots():
            fail_twin2d(
                f"{path}.node_id",
                "unknown_style_id",
                f"设备 {node_id} 引用了未知样式：{style_id}",
            )
        patch_map = dict(cast(dict[str, Any], node.get("patch") or {}))
        entry = dict(cast(dict[str, Any], patch_map.get(prim_id) or {}))
        merge_prim_patch(
            entry, op.patch, prim_kind, f"{path}.patch", allow_clear_null=True
        )
        if entry:
            patch_map[prim_id] = entry
        else:
            patch_map.pop(prim_id, None)
        node["patch"] = patch_map
    label = str(node.get("label") or node_id)
    return {
        "scope": "single_node_override",
        "target": "node_prim",
        "node_id": node_id,
        "prim_id": prim_id,
        "affected_node_count": 1,
        "affected_nodes": [{"id": node_id, "label": label}],
    }


def _apply_edge_field(
    edge: dict[str, Any], key: str, value: object, path: str
) -> None:
    """校验并写入单条连线的单个属性。Args: edge, key, value, path。"""
    if key == "route":
        if not isinstance(value, str) or value not in _EDGE_ROUTES:
            fail_twin2d(path, "invalid_edit", "走线无效")
        edge[key] = value
        return
    if key == "labelAt":
        ratio = finite_float(value)
        if ratio is None or not 0 <= ratio <= 1:
            fail_twin2d(path, "invalid_edit", "需 0..1")
        edge[key] = value
        return
    if key in {"styleId", "accent", "label"}:
        if not isinstance(value, str):
            fail_twin2d(path, "invalid_edit", "需要字符串")
        edge[key] = value
        return
    if key == "waypoints":
        points = cast(list[object], value) if isinstance(value, list) else None
        if points is None or not all(
            isinstance(pt, dict)
            and finite_float(cast(dict[str, Any], pt).get("x")) is not None
            and finite_float(cast(dict[str, Any], pt).get("y")) is not None
            for pt in points
        ):
            fail_twin2d(
                path,
                "invalid_edit",
                "waypoints 需为含有限 x/y 的点列表",
            )
        edge[key] = deepcopy(cast(object, value))


def _apply_edge_op(
    scene: dict[str, Any], op: Twin2dEditOp, path: str
) -> dict[str, object]:
    """应用单条 2D 连线实例的局部修改。Args: scene, op, path。"""
    edge_id = str(op.edge_id)
    edge = _find_by_id(_dict_list(scene.get("edges")), edge_id)
    if edge is None:
        fail_twin2d(
            f"{path}.edge_id", "unknown_edge_id", f"找不到 2D 连线：{edge_id}"
        )
    for key, value in op.patch.items():
        if key in FORBIDDEN_KEYS or key not in _EDGE_KEYS:
            fail_twin2d(
                f"{path}.patch.{key}", "invalid_edit", f"连线不支持修改 {key}"
            )
        _apply_edge_field(edge, key, value, f"{path}.patch.{key}")
    return {
        "scope": "edge",
        "target": "edge",
        "edge_id": edge_id,
        "affected_node_count": 0,
        "affected_nodes": [],
    }


def _apply_canvas_field(
    canvas: dict[str, Any], key: str, value: object, path: str
) -> None:
    """校验并写入 2D 画布的单个属性。Args: canvas, key, value, path。"""
    if key in {"width", "height", "grid", "patternGap", "patternWidth"}:
        number = finite_float(value)
        if number is None or number <= 0:
            fail_twin2d(path, "invalid_edit", "需要正有限数值")
        canvas[key] = value
        return
    if key == "showGrid":
        if not isinstance(value, bool):
            fail_twin2d(path, "invalid_edit", "需布尔")
        canvas[key] = value
        return
    if key == "backgroundFit":
        if not isinstance(value, str) or value not in _BG_FITS:
            fail_twin2d(path, "invalid_edit", "值无效")
        canvas[key] = value
        return
    if key == "pattern":
        if not isinstance(value, str) or value not in _PATTERNS:
            fail_twin2d(path, "invalid_edit", "底纹类型无效")
        canvas[key] = value
        return
    if key in {"background", "patternColor"}:
        if not isinstance(value, str):
            fail_twin2d(path, "invalid_edit", "需要字符串")
        canvas[key] = value


def _apply_canvas_op(
    scene: dict[str, Any], op: Twin2dEditOp, path: str
) -> dict[str, object]:
    """应用 2D 画布配置的局部修改。Args: scene, op, path。"""
    canvas = scene.get("canvas")
    if not isinstance(canvas, dict):
        canvas = {}
        scene["canvas"] = canvas
    typed_canvas = cast(dict[str, Any], canvas)
    for key, value in op.patch.items():
        if key in FORBIDDEN_KEYS or key not in _CANVAS_KEYS:
            fail_twin2d(
                f"{path}.patch.{key}", "invalid_edit", f"画布不支持修改 {key}"
            )
        _apply_canvas_field(typed_canvas, key, value, f"{path}.patch.{key}")
    return {
        "scope": "canvas",
        "target": "canvas",
        "affected_node_count": 0,
        "affected_nodes": [],
    }


_OP_HANDLERS = {  # 2D 局部编辑目标到处理函数的分派表
    "style": _apply_style_op,
    "style_prim": _apply_style_prim_op,
    "style_variant": _apply_style_variant_op,
    "node": _apply_node_op,
    "node_prim": _apply_node_prim_op,
    "edge": _apply_edge_op,
    "canvas": _apply_canvas_op,
}


def apply_twin2d_ops(
    config: dict[str, Any],
    ops: Sequence[Twin2dEditOp],
    module_type: str,
) -> tuple[dict[str, dict[str, Any]], list[dict[str, object]]]:
    """在节点配置副本上按序校验并执行 2D 稳定标识局部编辑操作。

    Args: config, ops, module_type。
    """
    if not ops:
        return {}, []
    if module_type != "twin-2d-view":
        fail_twin2d(
            "twin2d_ops", "invalid_edit", "仅 twin-2d-view 模块支持 twin2d_ops"
        )
    scene = config.get("twin2d")
    if not isinstance(scene, dict):
        fail_twin2d(
            "twin2d_ops", "invalid_edit", "当前节点缺少可局部修改的 twin2d 文档"
        )
    typed_scene = cast(dict[str, Any], scene)
    delta: dict[str, dict[str, Any]] = {}
    impacts: list[dict[str, object]] = []
    for index, op in enumerate(ops):
        path = f"twin2d_ops[{index}]"
        impact = _OP_HANDLERS[op.target](typed_scene, op, path)
        impacts.append(impact)
        delta[f"config_json.twin2d.{path}"] = {
            "target": op.target,
            "patch": deepcopy(op.patch),
            "impact": impact,
        }
    return delta, impacts

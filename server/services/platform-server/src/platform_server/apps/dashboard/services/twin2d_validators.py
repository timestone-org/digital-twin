"""提供 2D 孪生图元、字体、摆位与样式属性的严格字段校验与合并工具。"""

from __future__ import annotations

import math
import re
from collections.abc import Mapping
from copy import deepcopy
from typing import Any, NoReturn, cast

from lib.errors import FieldError, ValidationFailed

FORBIDDEN_KEYS = frozenset(  # 禁止通过局部补丁写入的保留键
    {"id", "kind", "children", "__proto__", "prototype", "constructor"}
)
_LEN_PATTERN = re.compile(r"^-?\d+(?:\.\d+)?(?:%|em)$")  # 字符串长度格式
STATUSES = frozenset(  # 合法 2D 节点状态枚举
    {"normal", "active", "warning", "alarm", "offline", "hidden"}
)
_TEXT_ALIGNS = frozenset({"left", "center", "right"})  # 文本对齐枚举
_TEXT_BASELINES = frozenset(  # 文本基线枚举
    {"auto", "flex-start", "center", "flex-end", "baseline"}
)
_AT_KINDS = frozenset({"flow", "fill", "abs", "anchor", "perim"})  # 摆位类型
_ANCHORS = frozenset(  # 九宫格锚点枚举
    {"tl", "tc", "tr", "ml", "mc", "mr", "bl", "bc", "br"}
)
_COND_KINDS = frozenset(  # 条件表达式种类枚举
    {"state", "status", "tag", "slot", "has", "field", "not"}
)
_TXT_SRC_KINDS = frozenset({"lit", "slot", "label", "id", "badge"})  # 文本来源
_ICO_SRC_KINDS = frozenset({"none", "name", "sprite", "asset", "draw"})  # 图标
_FILL_PAINT_KINDS = frozenset({"none", "color", "gradient"})  # 矢量填充种类
_BORDER_STYLES = frozenset({"solid", "dashed", "dotted"})  # 边框线型
_LAYOUT_FLOWS = frozenset({"row", "col", "none"})  # 盒排布方向
_LAYOUT_ALIGNS = frozenset({"start", "center", "end", "stretch"})  # 交叉轴对齐
_LAYOUT_JUSTIFIES = frozenset(  # 主轴对齐枚举
    {"start", "center", "end", "between", "around"}
)
_POINTER_EVENTS = frozenset({"auto", "none"})  # 指针响应模式
_CURSORS = frozenset({"default", "pointer", "move"})  # 光标样式枚举
_FONT_KEYS = frozenset(  # 字体补丁允许键集合
    {"family", "size", "weight", "letterSpacing", "color"}
)
_PRIM_COMMON_KEYS = frozenset(  # 全部图元共享可编辑属性
    {
        "at",
        "size",
        "minWidth",
        "maxWidth",
        "z",
        "opacity",
        "hidden",
        "when",
        "anim",
        "transition",
        "rotate",
        "scale",
        "transformOrigin",
        "pointerEvents",
        "keepUpright",
    }
)
_PRIM_EXTRA_KEYS: dict[str, frozenset[str]] = {  # 按图元类型扩展的可编辑属性
    "txt": frozenset(
        {
            "src",
            "font",
            "lineHeight",
            "align",
            "baseline",
            "nowrap",
            "ellipsis",
            "titleAttr",
            "shadows",
            "outline",
        }
    ),
    "box": frozenset(
        {
            "layout",
            "fills",
            "border",
            "radius",
            "shadows",
            "backdropBlur",
            "clip",
            "cursor",
        }
    ),
    "vec": frozenset(
        {"coord", "shape", "fill", "strokes", "gradients", "stretch"}
    ),
    "ico": frozenset({"src", "color"}),
}
_ALL_PRIM_PATCH_KEYS: frozenset[str] = _PRIM_COMMON_KEYS.union(
    *_PRIM_EXTRA_KEYS.values()
)  # 预置样式单机覆盖允许的全部图元键
_BOOL_PRIM_KEYS = frozenset(  # 布尔型图元属性集合
    {
        "hidden",
        "nowrap",
        "ellipsis",
        "titleAttr",
        "clip",
        "keepUpright",
        "stretch",
    }
)
_NUM_PRIM_KEYS = frozenset({"z", "rotate", "scale", "backdropBlur"})  # 数值属性
_STR_PRIM_KEYS = frozenset({"color", "transformOrigin"})  # 字符串图元属性
_LIST_DICT_PRIM_KEYS = frozenset(  # 对象数组型图元属性集合
    {"fills", "strokes", "shadows", "gradients"}
)
_ENUM_PRIM_VALUES: dict[str, tuple[frozenset[str], str]] = {  # 枚举属性表
    "align": (_TEXT_ALIGNS, "align 须为 left/center/right"),
    "baseline": (_TEXT_BASELINES, "baseline 取值不合法"),
    "pointerEvents": (_POINTER_EVENTS, "pointerEvents 须为 auto 或 none"),
    "cursor": (_CURSORS, "cursor 取值不合法"),
}
_FOUR_TUPLE_LEN = 4  # 四向边距与四角圆角数组长度


def fail_twin2d(field: str, code: str, message: str) -> NoReturn:
    """抛出带定位字段的 2D 局部编辑校验异常。Args: field, code, message。"""
    raise ValidationFailed(
        "2D 孪生局部修改不符合契约",
        details=(FieldError(field=field, code=code, message=message),),
    )


def finite_float(value: object) -> float | None:
    """将有限非布尔数值转为浮点数，不合法时返回 None。Args: value。"""
    if (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(value)
    ):
        return float(value)
    return None


def is_len(value: object) -> bool:
    """判断取值是否为合法的 2D 长度值。Args: value。"""
    if finite_float(value) is not None:
        return True
    if not isinstance(value, str):
        return False
    return value == "auto" or bool(_LEN_PATTERN.fullmatch(value))


def validate_size(
    value: object, path: str, *, is_strict_px: bool
) -> dict[str, Any]:
    """校验尺寸补丁对象。Args: value, path, is_strict_px。"""
    if not isinstance(value, dict):
        fail_twin2d(path, "invalid_edit", "size 必须为对象")
    typed = cast(dict[str, Any], value)
    for key, item in typed.items():
        if key not in {"w", "h"}:
            fail_twin2d(f"{path}.{key}", "invalid_edit", "size 仅支持 w 与 h")
        if is_strict_px:
            number = finite_float(item)
            if number is None or number <= 0:
                fail_twin2d(
                    f"{path}.{key}", "invalid_edit", "需要大于 0 的有限数值"
                )
        elif not is_len(item):
            fail_twin2d(f"{path}.{key}", "invalid_edit", "需要有效长度值")
    return typed


def validate_condition(value: object, path: str) -> None:
    """校验条件表达式对象结构。Args: value, path。"""
    if value is None:
        return
    if not isinstance(value, dict):
        fail_twin2d(path, "invalid_edit", "条件必须为对象或 null")
    kind = cast(dict[str, Any], value).get("kind")
    if not isinstance(kind, str) or kind not in _COND_KINDS:
        fail_twin2d(f"{path}.kind", "invalid_edit", "未知条件类型")


def _validate_inset(item: object, path: str) -> None:
    """校验摆位四向内缩数组。Args: item, path。"""
    items = cast(list[object], item) if isinstance(item, list) else None
    if (
        items is None
        or len(items) != _FOUR_TUPLE_LEN
        or not all(is_len(entry) for entry in items)
    ):
        fail_twin2d(path, "invalid_edit", "inset 需为 4 项长度数组")


def _validate_at_field(key: str, item: object, path: str) -> None:
    """校验图元摆位对象中的单个属性。Args: key, item, path。"""
    if key == "kind":
        if not isinstance(item, str) or item not in _AT_KINDS:
            fail_twin2d(path, "invalid_edit", "摆位 kind 不合法")
        return
    if key in {"left", "right", "top", "bottom"}:
        if item is not None and not is_len(item):
            fail_twin2d(path, "invalid_edit", "需要有效长度或 null")
        return
    if key in {"dx", "dy", "t", "gap"}:
        if finite_float(item) is None:
            fail_twin2d(path, "invalid_edit", "需要有限数值")
        return
    if key in {"tx", "ty"}:
        if not isinstance(item, str):
            fail_twin2d(path, "invalid_edit", "需要字符串")
        return
    if key == "anchor":
        if not isinstance(item, str) or item not in _ANCHORS:
            fail_twin2d(path, "invalid_edit", "无效的九宫格锚点")
        return
    if key == "inset":
        _validate_inset(item, path)
        return
    fail_twin2d(path, "invalid_edit", f"摆位不支持字段 {key}")


def _validate_at(value: object, path: str) -> dict[str, Any]:
    """校验图元摆位补丁对象。Args: value, path。"""
    if not isinstance(value, dict):
        fail_twin2d(path, "invalid_edit", "at 必须为对象")
    typed = cast(dict[str, Any], value)
    for key, item in typed.items():
        _validate_at_field(key, item, f"{path}.{key}")
    return typed


def _validate_font(value: object, path: str) -> dict[str, Any]:
    """校验字体补丁对象。Args: value, path。"""
    if not isinstance(value, dict):
        fail_twin2d(path, "invalid_edit", "font 必须为对象")
    typed = cast(dict[str, Any], value)
    for key, item in typed.items():
        if key not in _FONT_KEYS:
            fail_twin2d(f"{path}.{key}", "invalid_edit", f"字体不支持 {key}")
        if item is None:
            continue
        if key in {"size", "letterSpacing"} and finite_float(item) is None:
            fail_twin2d(f"{path}.{key}", "invalid_edit", "需要有限数值")
        if key == "weight" and not (
            finite_float(item) is not None or isinstance(item, str)
        ):
            fail_twin2d(f"{path}.{key}", "invalid_edit", "weight 需数值或字符")
        if key in {"family", "color"} and not isinstance(item, str):
            fail_twin2d(f"{path}.{key}", "invalid_edit", "需要字符串")
    return typed


def _validate_src(
    value: object, prim_kind: str | None, path: str
) -> dict[str, Any]:
    """校验文本或图标图元的来源配置。Args: value, prim_kind, path。"""
    if not isinstance(value, dict):
        fail_twin2d(path, "invalid_edit", "src 必须为对象")
    typed = cast(dict[str, Any], value)
    kind = typed.get("kind")
    allowed = (
        _TXT_SRC_KINDS
        if prim_kind == "txt"
        else (
            _ICO_SRC_KINDS
            if prim_kind == "ico"
            else _TXT_SRC_KINDS | _ICO_SRC_KINDS
        )
    )
    if not isinstance(kind, str) or kind not in allowed:
        fail_twin2d(f"{path}.kind", "invalid_edit", "无效的图元来源类型")
    if kind == "lit" and not isinstance(typed.get("text"), str):
        fail_twin2d(f"{path}.text", "invalid_edit", "字面量文本需要 text 串")
    if kind == "slot" and not (
        isinstance(typed.get("slot"), str) and str(typed["slot"]).strip()
    ):
        fail_twin2d(f"{path}.slot", "invalid_edit", "槽位文本需要非空 slot 键")
    return typed


def _validate_radius(value: object, path: str) -> None:
    """校验图元圆角配置取值。Args: value, path。"""
    items = cast(list[object], value) if isinstance(value, list) else None
    is_quad = (
        items is not None
        and len(items) == _FOUR_TUPLE_LEN
        and all(finite_float(item) is not None for item in items)
    )
    if not (
        finite_float(cast(object, value)) is not None
        or value == "pill"
        or is_quad
    ):
        fail_twin2d(path, "invalid_edit", "radius 需数值、pill 或 4 项数组")


def _validate_outline(value: object, path: str) -> None:
    """校验文本描边配置对象。Args: value, path。"""
    if value is None:
        return
    if not isinstance(value, dict):
        fail_twin2d(path, "invalid_edit", "outline 须为对象或 null")
    typed = cast(dict[str, Any], value)
    if "width" in typed and finite_float(typed["width"]) is None:
        fail_twin2d(f"{path}.width", "invalid_edit", "需要有限数值")
    if "color" in typed and not isinstance(typed["color"], str):
        fail_twin2d(f"{path}.color", "invalid_edit", "需要字符串")


def _validate_layout_field(key: str, item: object, path: str) -> None:
    """校验盒图元排布中的单个字段。Args: key, item, path。"""
    if key == "flow":
        if item not in _LAYOUT_FLOWS:
            fail_twin2d(path, "invalid_edit", "flow 须 row/col/none")
        return
    if key == "align":
        if item not in _LAYOUT_ALIGNS:
            fail_twin2d(path, "invalid_edit", "align 取值不合法")
        return
    if key == "justify":
        if item not in _LAYOUT_JUSTIFIES:
            fail_twin2d(path, "invalid_edit", "justify 不合法")
        return
    if key == "gap":
        if finite_float(item) is None:
            fail_twin2d(path, "invalid_edit", "gap 需要有限数值")
        return
    if key == "wrap":
        if not isinstance(item, bool):
            fail_twin2d(path, "invalid_edit", "wrap 需要布尔值")
        return
    if key == "pad":
        pad = cast(list[object], item) if isinstance(item, list) else None
        if (
            pad is None
            or len(pad) != _FOUR_TUPLE_LEN
            or not all(finite_float(entry) is not None for entry in pad)
        ):
            fail_twin2d(path, "invalid_edit", "pad 需 4 项数值")
        return
    fail_twin2d(path, "invalid_edit", f"layout 不支持 {key}")


def _validate_layout(layout: Mapping[str, Any], path: str) -> None:
    """校验盒图元排布补丁字段。Args: layout, path。"""
    for key, item in layout.items():
        _validate_layout_field(key, item, f"{path}.{key}")


def _validate_border_field(key: str, item: object, path: str) -> None:
    """校验盒图元边框中的单个字段。Args: key, item, path。"""
    if key == "width":
        if finite_float(item) is None:
            fail_twin2d(path, "invalid_edit", "width 需要有限数值")
        return
    if key == "style":
        if item not in _BORDER_STYLES:
            fail_twin2d(path, "invalid_edit", "style 取值不合法")
        return
    if key == "color":
        if not isinstance(item, str):
            fail_twin2d(path, "invalid_edit", "color 需要字符串")
        return
    if key == "sides":
        if not isinstance(item, dict):
            fail_twin2d(path, "invalid_edit", "sides 需要对象")
        return
    fail_twin2d(path, "invalid_edit", f"border 不支持 {key}")


def _validate_border(border: Mapping[str, Any], path: str) -> None:
    """校验盒图元边框补丁字段。Args: border, path。"""
    for key, item in border.items():
        _validate_border_field(key, item, f"{path}.{key}")


def _validate_bounded_scalar(key: str, value: object, path: str) -> bool:
    """校验带范围或可空约束的标量图元属性。Args: key, value, path。"""
    if key == "opacity":
        number = finite_float(value)
        if number is None or not 0 <= number <= 1:
            fail_twin2d(path, "invalid_edit", "opacity 须在 0 到 1 之间")
        return True
    if key == "lineHeight":
        if value is not None:
            number = finite_float(value)
            if number is None or number <= 0:
                fail_twin2d(path, "invalid_edit", "lineHeight 须为正数或 null")
        return True
    if key in {"minWidth", "maxWidth"}:
        if value is not None and not is_len(value):
            fail_twin2d(path, "invalid_edit", "需要有效长度或 null")
        return True
    return False


def _validate_prim_scalar(key: str, value: object, path: str) -> bool:
    """校验标量与枚举类图元属性，命中该分类时返回 True。

    Args: key, value, path。
    """
    if key in _ENUM_PRIM_VALUES:
        allowed, msg = _ENUM_PRIM_VALUES[key]
        if not isinstance(value, str) or value not in allowed:
            fail_twin2d(path, "invalid_edit", msg)
        return True
    if key in _BOOL_PRIM_KEYS:
        if not isinstance(value, bool):
            fail_twin2d(path, "invalid_edit", "需要布尔值")
        return True
    if key in _NUM_PRIM_KEYS:
        if finite_float(value) is None:
            fail_twin2d(path, "invalid_edit", "需要有限数值")
        return True
    if key in _STR_PRIM_KEYS:
        if not isinstance(value, str):
            fail_twin2d(path, "invalid_edit", "需要字符串")
        return True
    return _validate_bounded_scalar(key, value, path)


def _validate_prim_object(key: str, value: object, path: str) -> None:
    """校验对象型图元属性字段。Args: key, value, path。"""
    if value is not None and not isinstance(value, dict):
        fail_twin2d(path, "invalid_edit", f"{key} 须为对象")
    if key == "layout" and isinstance(value, dict):
        _validate_layout(cast(dict[str, Any], value), path)
    if key == "border" and isinstance(value, dict):
        _validate_border(cast(dict[str, Any], value), path)


def _validate_size_len(value: object, path: str) -> None:
    """校验允许百分比与自动值的图元尺寸字段。Args: value, path。"""
    validate_size(value, path, is_strict_px=False)


def _validate_fill(value: object, path: str) -> None:
    """校验矢量图元填充配置对象。Args: value, path。"""
    if (
        not isinstance(value, dict)
        or cast(dict[str, Any], value).get("kind") not in _FILL_PAINT_KINDS
    ):
        fail_twin2d(path, "invalid_edit", "fill 需包含合法的 kind")


_COMPLEX_PRIM_VALIDATORS = {  # 结构化图元字段到独立校验器的分派表
    "at": _validate_at,
    "size": _validate_size_len,
    "font": _validate_font,
    "when": validate_condition,
    "radius": _validate_radius,
    "outline": _validate_outline,
    "fill": _validate_fill,
}


def _validate_prim_complex(
    key: str, value: object, prim_kind: str | None, path: str
) -> None:
    """校验结构化图元属性字段。Args: key, value, prim_kind, path。"""
    if key == "src":
        _validate_src(value, prim_kind, path)
        return
    validator = _COMPLEX_PRIM_VALIDATORS.get(key)
    if validator is not None:
        validator(value, path)
        return
    if key in {"layout", "border", "anim", "transition", "shape"}:
        _validate_prim_object(key, value, path)
        return
    if key in _LIST_DICT_PRIM_KEYS:
        items = cast(list[object], value) if isinstance(value, list) else None
        if items is None or not all(isinstance(item, dict) for item in items):
            fail_twin2d(path, "invalid_edit", f"{key} 须为对象数组")


def _apply_prim_value(
    target: dict[str, Any],
    key: str,
    value: object,
    *,
    allow_clear_null: bool,
) -> None:
    """将已校验的单个图元属性合并写入目标字典。

    Args: target, key, value, allow_clear_null。
    """
    if value is None and allow_clear_null:
        target.pop(key, None)
        return
    if key == "font" and isinstance(value, dict):
        merged_font = dict(cast(dict[str, Any], target.get("font") or {}))
        for fkey, fval in cast(dict[str, Any], value).items():
            if fval is None:
                merged_font.pop(fkey, None)
            else:
                merged_font[fkey] = deepcopy(fval)
        target["font"] = merged_font
        return
    if key == "at" and isinstance(value, dict):
        prev_at = target.get("at")
        next_at = cast(dict[str, Any], value)
        previous_at = (
            cast(dict[str, Any], prev_at) if isinstance(prev_at, dict) else None
        )
        same_kind = previous_at is not None and (
            "kind" not in next_at
            or next_at.get("kind") == previous_at.get("kind")
        )
        target["at"] = (
            {**previous_at, **deepcopy(next_at)}
            if same_kind and previous_at is not None
            else deepcopy(next_at)
        )
        return
    if key in {"size", "layout", "border"} and isinstance(value, dict):
        prev_map = target.get(key)
        next_map = cast(dict[str, Any], value)
        target[key] = (
            {**cast(dict[str, Any], prev_map), **deepcopy(next_map)}
            if isinstance(prev_map, dict)
            else deepcopy(next_map)
        )
        return
    target[key] = deepcopy(value)


def merge_prim_patch(
    target: dict[str, Any],
    patch: Mapping[str, Any],
    prim_kind: str | None,
    path: str,
    *,
    allow_clear_null: bool,
) -> None:
    """校验并将图元补丁合并写入目标图元或覆盖字典。

    Args: target, patch, prim_kind, path, allow_clear_null。
    """
    allowed = (
        _ALL_PRIM_PATCH_KEYS
        if prim_kind is None
        else _PRIM_COMMON_KEYS | _PRIM_EXTRA_KEYS.get(prim_kind, frozenset())
    )
    for key, value in patch.items():
        if key in FORBIDDEN_KEYS or key not in allowed:
            fail_twin2d(
                f"{path}.{key}", "invalid_edit", f"图元不支持修改字段 {key}"
            )
        if not (value is None and allow_clear_null) and not (
            _validate_prim_scalar(key, value, f"{path}.{key}")
        ):
            _validate_prim_complex(key, value, prim_kind, f"{path}.{key}")
        _apply_prim_value(target, key, value, allow_clear_null=allow_clear_null)

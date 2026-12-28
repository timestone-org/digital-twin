"""提供 2D 设备内部图元自动对齐与可复用样式复制导入导出服务（DT-09）。"""

from __future__ import annotations

import math
import uuid
from collections.abc import Mapping, Sequence
from copy import deepcopy
from dataclasses import dataclass
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from lib.errors import FieldError, ValidationFailed
from platform_server.apps.dashboard.crud import node_crud
from platform_server.apps.dashboard.models import Dashboard, DashboardNode
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dAlignGroupIn,
    Twin2dAlignIn,
    Twin2dAlignOut,
    Twin2dPrimAlignDeltaOut,
    Twin2dTextCheckOut,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    require_dashboard,
    require_version,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    load_state,
    record_snapshot,
)
from platform_server.apps.dashboard.services.twin2d_style_service import (
    manage_twin2d_styles,
)

__all__ = ["align_twin2d_prims", "manage_twin2d_styles"]

_DEFAULT_BOX_W = 160.0  # 2D 样式缺省宽度像素
_DEFAULT_BOX_H = 110.0  # 2D 样式缺省高度像素
_DEFAULT_FONT_SIZE = 12.0  # 2D 文本图元缺省字号像素
_DEFAULT_PRIM_W = 48.0  # 图元未显式声明宽度时的估算宽度
_DEFAULT_PRIM_H = 18.0  # 图元未显式声明高度时的估算高度
_ASCII_CHAR_RATIO = 0.62  # ASCII 字符相对字号估算宽比
_CJK_CHAR_RATIO = 1.05  # 非 ASCII 字符相对字号估算宽比
_ASCII_MAX_ORD = 127  # ASCII 码值上界
_DEFAULT_COL_GAP = 8.0  # 表格列对齐缺省列间距
_MIN_DISTRIBUTE_PRIMS = 3  # 无固定间距分布所需最少图元数


@dataclass
class _PrimRect:
    """表示参与 2D 内部对齐运算的单个图元绝对矩形与引用。"""

    prim_id: str
    left: float
    top: float
    width: float
    height: float
    prim: dict[str, Any]


def _fail_layout(field: str, code: str, message: str) -> ValidationFailed:
    """构造带字段定位的 2D 内部排版或样式管理校验异常。

    Args: field, code, message。
    """
    return ValidationFailed(
        "2D 内部排版或样式操作不合法",
        details=(FieldError(field=field, code=code, message=message),),
    )


def _dict_items(raw: object) -> list[dict[str, Any]]:
    """提取列表中的全部字典元素。Args: raw。"""
    if not isinstance(raw, list):
        return []
    return [
        cast(dict[str, Any], item)
        for item in cast(list[object], raw)
        if isinstance(item, dict)
    ]


def _as_px(value: object, default: float) -> float:
    """解析数值像素值，缺失或非有限数时回退默认值。Args: value, default。"""
    if (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(value)
    ):
        return float(value)
    return default


def _walk_prims_map(
    prims: Sequence[dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    """递归收集图元树中全部具名图元标识到对象的映射。Args: prims。"""
    found: dict[str, dict[str, Any]] = {}
    for prim in prims:
        prim_id = prim.get("id")
        if isinstance(prim_id, str) and prim_id:
            found[prim_id] = prim
        if prim.get("kind") == "box":
            found.update(_walk_prims_map(_dict_items(prim.get("children"))))
    return found


def _style_dimensions(style: Mapping[str, Any]) -> tuple[float, float]:
    """读取 2D 节点样式的宽高尺寸。Args: style。"""
    size = style.get("size")
    if isinstance(size, dict):
        typed = cast(dict[str, Any], size)
        return (
            _as_px(typed.get("w"), _DEFAULT_BOX_W),
            _as_px(typed.get("h"), _DEFAULT_BOX_H),
        )
    return (
        _as_px(style.get("w"), _DEFAULT_BOX_W),
        _as_px(style.get("h"), _DEFAULT_BOX_H),
    )


def _estimate_text_width(text: str, font_size: float) -> float:
    """按字号与字符种类估算文本渲染像素宽度。Args: text, font_size。"""
    units = sum(
        _ASCII_CHAR_RATIO if ord(char) <= _ASCII_MAX_ORD else _CJK_CHAR_RATIO
        for char in text
    )
    return round(units * font_size, 2)


def _prim_rect(
    prim_id: str,
    prim: dict[str, Any],
    override_patch: Mapping[str, Any] | None,
) -> _PrimRect:
    """解析图元（叠加可选单机覆盖补丁）的绝对坐标与尺寸矩形。

    Args: prim_id, prim, override_patch。
    """
    base_at = prim.get("at")
    patch_at = override_patch.get("at") if override_patch else None
    merged_at: dict[str, Any] = {}
    if isinstance(base_at, dict):
        merged_at.update(cast(dict[str, Any], base_at))
    if isinstance(patch_at, dict):
        merged_at.update(cast(dict[str, Any], patch_at))
    base_size = prim.get("size")
    patch_size = override_patch.get("size") if override_patch else None
    merged_size: dict[str, Any] = {}
    if isinstance(base_size, dict):
        merged_size.update(cast(dict[str, Any], base_size))
    if isinstance(patch_size, dict):
        merged_size.update(cast(dict[str, Any], patch_size))
    font = prim.get("font")
    font_size = (
        _as_px(cast(dict[str, Any], font).get("size"), _DEFAULT_FONT_SIZE)
        if isinstance(font, dict)
        else _DEFAULT_FONT_SIZE
    )
    default_h = max(_DEFAULT_PRIM_H, round(font_size * 1.35, 1))
    return _PrimRect(
        prim_id=prim_id,
        left=_as_px(merged_at.get("left"), 0.0),
        top=_as_px(merged_at.get("top"), 0.0),
        width=_as_px(merged_size.get("w"), _DEFAULT_PRIM_W),
        height=_as_px(merged_size.get("h"), default_h),
        prim=prim,
    )


def _align_single_prim(
    item: _PrimRect,
    axis: str,
    ref_edges: tuple[float, float, float, float],
) -> None:
    """按参考边界将单个图元对齐至目标方向。Args: item, axis, ref_edges。"""
    ref_left, ref_right, ref_top, ref_bottom = ref_edges
    if axis == "left":
        item.left = round(ref_left, 2)
        return
    if axis == "right":
        item.left = round(ref_right - item.width, 2)
        return
    if axis == "hcenter":
        item.left = round((ref_left + ref_right) / 2.0 - item.width / 2.0, 2)
        return
    if axis == "top":
        item.top = round(ref_top, 2)
        return
    if axis == "bottom":
        item.top = round(ref_bottom - item.height, 2)
        return
    item.top = round((ref_top + ref_bottom) / 2.0 - item.height / 2.0, 2)


def _align_axis_group(
    rects: Sequence[_PrimRect],
    group: Twin2dAlignGroupIn,
) -> None:
    """对同组图元执行指定轴向对齐或分布计算。Args: rects, group。"""
    anchor = (
        next(
            (item for item in rects if item.prim_id == group.anchor_prim_id),
            None,
        )
        if group.anchor_prim_id
        else None
    )
    if group.anchor_prim_id and anchor is None:
        raise _fail_layout(
            f"groups[{group.group_id}].anchor_prim_id",
            "unknown_anchor_prim",
            f"基准图元不在分组内：{group.anchor_prim_id}",
        )
    if group.axis in {"distribute_x", "distribute_y"}:
        _distribute_prims(rects, group.axis, group.gap_px, anchor)
        return
    if anchor is not None:
        ref_edges = (
            anchor.left,
            anchor.left + anchor.width,
            anchor.top,
            anchor.top + anchor.height,
        )
    else:
        ref_edges = (
            min(item.left for item in rects),
            max(item.left + item.width for item in rects),
            min(item.top for item in rects),
            max(item.top + item.height for item in rects),
        )
    for item in rects:
        _align_single_prim(item, group.axis, ref_edges)


def _distribute_prims(
    rects: Sequence[_PrimRect],
    axis: str,
    gap_px: float | None,
    anchor: _PrimRect | None,
) -> None:
    """沿水平或垂直方向对同组图元执行等距分布或固定间距排布。

    Args: rects, axis, gap_px, anchor。
    """
    is_x = axis == "distribute_x"
    ordered = sorted(
        rects,
        key=lambda item: (item.left if is_x else item.top, item.prim_id),
    )
    if gap_px is not None:
        start_item = anchor if anchor is not None else ordered[0]
        cursor = start_item.left if is_x else start_item.top
        if anchor is not None and anchor in ordered:
            ordered = [
                anchor,
                *[item for item in ordered if item is not anchor],
            ]
        for item in ordered:
            if is_x:
                item.left = round(cursor, 2)
                cursor += item.width + gap_px
            else:
                item.top = round(cursor, 2)
                cursor += item.height + gap_px
        return
    if len(ordered) < _MIN_DISTRIBUTE_PRIMS:
        return
    start = ordered[0].left if is_x else ordered[0].top
    end = (
        ordered[-1].left + ordered[-1].width
        if is_x
        else ordered[-1].top + ordered[-1].height
    )
    total = sum(item.width if is_x else item.height for item in ordered)
    step = (end - start - total) / (len(ordered) - 1)
    cursor = start
    for index, item in enumerate(ordered):
        if index == len(ordered) - 1:
            break
        if is_x:
            item.left = round(cursor, 2)
            cursor += item.width + step
        else:
            item.top = round(cursor, 2)
            cursor += item.height + step


def _align_table_columns(
    row_rects: Sequence[Sequence[_PrimRect]],
    group: Twin2dAlignGroupIn,
) -> None:
    """按行列矩阵对齐多行标签/数值/单位列并逐行垂直居中。

    Args: row_rects, group。
    """
    col_count = max(len(row) for row in row_rects)
    col_gap = group.gap_px if group.gap_px is not None else _DEFAULT_COL_GAP
    col_widths = [
        max(
            (row[col].width for row in row_rects if col < len(row)),
            default=_DEFAULT_PRIM_W,
        )
        for col in range(col_count)
    ]
    base_left = min(row[0].left for row in row_rects if row)
    col_lefts: list[float] = []
    cursor_x = base_left
    for width in col_widths:
        col_lefts.append(cursor_x)
        cursor_x += width + col_gap
    cursor_y = min(min(item.top for item in row) for row in row_rects)
    for row_index, row in enumerate(row_rects):
        row_height = max(item.height for item in row)
        if group.row_gap_px is not None and row_index > 0:
            row_top = cursor_y
        else:
            row_top = min(item.top for item in row)
        row_center_y = row_top + row_height / 2.0
        for col_index, item in enumerate(row):
            align = (
                group.column_aligns[col_index]
                if col_index < len(group.column_aligns)
                else "left"
            )
            col_left = col_lefts[col_index]
            col_width = col_widths[col_index]
            if align == "right":
                item.left = round(col_left + col_width - item.width, 2)
            elif align == "center":
                item.left = round(col_left + (col_width - item.width) / 2.0, 2)
            else:
                item.left = round(col_left, 2)
            item.top = round(row_center_y - item.height / 2.0, 2)
        cursor_y = row_top + row_height + (group.row_gap_px or 0.0)


def _check_text_samples(
    rects: Mapping[str, _PrimRect],
    sample_texts: Mapping[str, str],
    box_width: float,
) -> list[Twin2dTextCheckOut]:
    """基于样本文案估算文本宽度并核查越界及同级图元重叠。

    Args: rects, sample_texts, box_width。
    """
    checks: list[Twin2dTextCheckOut] = []
    for prim_id, text in sample_texts.items():
        rect = rects.get(prim_id)
        if rect is None:
            continue
        font = rect.prim.get("font")
        font_size = (
            _as_px(cast(dict[str, Any], font).get("size"), _DEFAULT_FONT_SIZE)
            if isinstance(font, dict)
            else _DEFAULT_FONT_SIZE
        )
        estimated = _estimate_text_width(text, font_size)
        effective_right = rect.left + max(rect.width, estimated)
        is_overflow = effective_right > box_width or estimated > rect.width
        overlapping: list[str] = []
        for other_id, other in rects.items():
            if other_id == prim_id:
                continue
            x_overlap = (
                rect.left < other.left + other.width
                and effective_right > other.left
            )
            y_overlap = (
                rect.top < other.top + other.height
                and rect.top + rect.height > other.top
            )
            if x_overlap and y_overlap:
                overlapping.append(other_id)
        checks.append(
            Twin2dTextCheckOut(
                prim_id=prim_id,
                sample_text=text,
                estimated_width_px=estimated,
                box_width_px=rect.width,
                is_overflow=is_overflow,
                overlapping_prim_ids=sorted(overlapping),
            )
        )
    return checks


def _write_prim_position(
    scope: str,
    target_style: dict[str, Any],
    target_entity: dict[str, Any] | None,
    prim_id: str,
    new_left: float,
    new_top: float,
) -> None:
    """按作用域将对齐后的坐标写入共享样式图元或单台设备覆盖补丁。

    Args: scope, target_style, target_entity, prim_id, new_left, new_top。
    """
    if scope == "style":
        prim = _walk_prims_map(_dict_items(target_style.get("prims")))[prim_id]
        base_at = prim.get("at")
        next_at: dict[str, Any] = (
            dict(cast(dict[str, Any], base_at))
            if isinstance(base_at, dict)
            else {"kind": "abs"}
        )
        next_at["kind"] = next_at.get("kind") or "abs"
        next_at["left"] = new_left
        next_at["top"] = new_top
        prim["at"] = next_at
        return
    if target_entity is None:
        return
    patch_map = dict(cast(dict[str, Any], target_entity.get("patch") or {}))
    entry = dict(cast(dict[str, Any], patch_map.get(prim_id) or {}))
    base_at = entry.get("at")
    next_override_at: dict[str, Any] = (
        dict(cast(dict[str, Any], base_at))
        if isinstance(base_at, dict)
        else {"kind": "abs"}
    )
    next_override_at["kind"] = next_override_at.get("kind") or "abs"
    next_override_at["left"] = new_left
    next_override_at["top"] = new_top
    entry["at"] = next_override_at
    patch_map[prim_id] = entry
    target_entity["patch"] = patch_map


def _validate_twin2d_scene(
    node: DashboardNode | None,
) -> tuple[DashboardNode, dict[str, Any]]:
    """校验目标 2D 孪生节点并返回其配置深拷贝。Args: node。"""
    if node is None:
        raise _fail_layout(
            "node_id", "unknown_node_id", "目标节点不在当前大屏内"
        )
    if node.module_type != "twin-2d-view":
        raise _fail_layout(
            "node_id", "unsupported_module", "仅 twin-2d-view 节点支持此操作"
        )
    config = deepcopy(node.config_json or {})
    scene = config.get("twin2d")
    if not isinstance(scene, dict):
        raise _fail_layout(
            "node_id", "missing_twin2d", "当前节点缺少 twin2d 配置文档"
        )
    return node, config


async def _load_align_target(
    session: AsyncSession,
    dashboard_id: uuid.UUID,
    payload: Twin2dAlignIn,
) -> tuple[Dashboard, DashboardState | None, DashboardNode, dict[str, Any]]:
    """按预演或落库模式加载 2D 图元对齐所需的大屏与目标节点配置。

    Args: session, dashboard_id, payload。
    """
    if payload.is_dry_run:
        dashboard = await require_dashboard(session, dashboard_id)
        raw_node = await node_crud.get_in_dashboard(
            session, dashboard.id, payload.node_id
        )
        node, next_config = _validate_twin2d_scene(raw_node)
        return dashboard, None, node, next_config
    dashboard = await locked_dashboard(session, dashboard_id)
    if payload.expected_version is not None:
        require_version(dashboard, payload.expected_version)
    state = await load_state(session, dashboard.id)
    raw_node = next(
        (item for item in state.nodes if item.id == payload.node_id), None
    )
    node, next_config = _validate_twin2d_scene(raw_node)
    return dashboard, state, node, next_config


def _resolve_align_target(
    scene: dict[str, Any], payload: Twin2dAlignIn
) -> tuple[dict[str, Any], dict[str, Any] | None, list[str]]:
    """按 style 或 node_override 解析目标样式对象与受影响设备列表。

    Args: scene, payload。
    """
    styles = _dict_items(scene.get("styles"))
    entities = _dict_items(scene.get("nodes"))
    if payload.scope == "style":
        style = next(
            (item for item in styles if item.get("id") == payload.style_id),
            None,
        )
        if style is None:
            raise _fail_layout(
                "style_id",
                "unknown_style_id",
                f"找不到 2D 样式：{payload.style_id}",
            )
        affected = [
            str(item.get("id") or "")
            for item in entities
            if item.get("styleId") == payload.style_id
        ]
        return style, None, affected
    entity = next(
        (item for item in entities if item.get("id") == payload.entity_id),
        None,
    )
    if entity is None:
        raise _fail_layout(
            "entity_id",
            "unknown_entity_id",
            f"找不到 2D 设备：{payload.entity_id}",
        )
    style_id = str(entity.get("styleId") or "")
    style = next((item for item in styles if item.get("id") == style_id), None)
    if style is None:
        raise _fail_layout(
            "entity_id",
            "unknown_style_id",
            f"设备引用的样式不在文档 styles 中：{style_id}",
        )
    return style, entity, [str(entity.get("id") or "")]


async def _persist_align_changes(
    session: AsyncSession,
    dashboard: Dashboard,
    state: DashboardState,
    node: DashboardNode,
    next_config: dict[str, Any],
    caller_id: uuid.UUID | None,
) -> int:
    """持久化 2D 内部图元对齐变更，自动留存前序快照并递增版本。

    Args: session, dashboard, state, node, next_config, caller_id。
    """
    record_snapshot(
        session,
        dashboard=dashboard,
        state=state,
        source_action="pre_edit",
        label="2D 内部图元对齐前自动备份",
        created_by=caller_id,
    )
    node.config_json = next_config
    if hasattr(node, "_sa_instance_state"):
        flag_modified(node, "config_json")
    bump_version(dashboard)
    await session.flush()
    return dashboard.row_version


async def align_twin2d_prims(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: Twin2dAlignIn,
    caller_id: uuid.UUID | None,
) -> Twin2dAlignOut:
    """按显式分组与容差自动对齐 2D 样式或单机覆盖图元，支持样本文案核查。

    Args: session, dashboard_id, payload, caller_id。
    """
    dashboard, state, node, next_config = await _load_align_target(
        session, dashboard_id, payload
    )
    scene = cast(dict[str, Any], next_config["twin2d"])
    style, target_entity, affected_devices = _resolve_align_target(
        scene, payload
    )
    prim_map = _walk_prims_map(_dict_items(style.get("prims")))
    override_table = (
        cast(dict[str, Any], target_entity.get("patch") or {})
        if target_entity is not None
        else {}
    )
    rects = {
        prim_id: _prim_rect(
            prim_id,
            prim,
            (
                cast(dict[str, Any], override_table.get(prim_id))
                if isinstance(override_table.get(prim_id), dict)
                else None
            ),
        )
        for prim_id, prim in prim_map.items()
    }
    deltas = _execute_align_groups(payload, rects, style, target_entity)
    box_width, _ = _style_dimensions(style)
    text_checks = _check_text_samples(rects, payload.sample_texts, box_width)
    warnings = [
        f"图元 {check.prim_id} 在样本「{check.sample_text}」下存在越界或重叠"
        for check in text_checks
        if check.is_overflow or check.overlapping_prim_ids
    ]
    changed_count = sum(1 for delta in deltas if delta.is_changed)
    saved_version: int | None = None
    if state is not None:
        saved_version = (
            await _persist_align_changes(
                session, dashboard, state, node, next_config, caller_id
            )
            if changed_count > 0
            else dashboard.row_version
        )
    return Twin2dAlignOut(
        dashboard_id=dashboard.id,
        node_id=node.id,
        scope=payload.scope,
        style_id=str(style.get("id") or ""),
        entity_id=payload.entity_id,
        current_version=dashboard.row_version,
        saved_version=saved_version,
        is_dry_run=payload.is_dry_run,
        affected_device_ids=affected_devices,
        changed_count=changed_count,
        deltas=deltas,
        text_checks=text_checks,
        warnings=warnings,
    )


def _execute_align_groups(
    payload: Twin2dAlignIn,
    rects: Mapping[str, _PrimRect],
    style: dict[str, Any],
    target_entity: dict[str, Any] | None,
) -> list[Twin2dPrimAlignDeltaOut]:
    """依次运行全部图元对齐分组并写回超出容差阈值的新坐标。

    Args: payload, rects, style, target_entity。
    """
    deltas: list[Twin2dPrimAlignDeltaOut] = []
    for group in payload.groups:
        target_ids = (
            [prim_id for row in group.table_rows for prim_id in row]
            if group.axis == "table_columns"
            else list(group.prim_ids)
        )
        missing = [prim_id for prim_id in target_ids if prim_id not in rects]
        if missing:
            raise _fail_layout(
                f"groups[{group.group_id}]",
                "unknown_prim_id",
                f"分组包含未知图元：{', '.join(missing)}",
            )
        before = {
            prim_id: (rects[prim_id].left, rects[prim_id].top)
            for prim_id in target_ids
        }
        if group.axis == "table_columns":
            row_rects = [
                [rects[prim_id] for prim_id in row] for row in group.table_rows
            ]
            _align_table_columns(row_rects, group)
        else:
            _align_axis_group([rects[prim_id] for prim_id in target_ids], group)
        for prim_id in target_ids:
            rect = rects[prim_id]
            old_left, old_top = before[prim_id]
            deviation = round(
                math.hypot(rect.left - old_left, rect.top - old_top), 2
            )
            if deviation <= group.tolerance_px:
                rect.left, rect.top = old_left, old_top
                is_changed = False
            else:
                is_changed = deviation > 0.0
                if is_changed:
                    _write_prim_position(
                        payload.scope,
                        style,
                        target_entity,
                        prim_id,
                        rect.left,
                        rect.top,
                    )
            deltas.append(
                Twin2dPrimAlignDeltaOut(
                    group_id=group.group_id,
                    prim_id=prim_id,
                    before_left=old_left,
                    before_top=old_top,
                    after_left=rect.left,
                    after_top=rect.top,
                    deviation_px=deviation,
                    is_changed=is_changed,
                )
            )
    return deltas

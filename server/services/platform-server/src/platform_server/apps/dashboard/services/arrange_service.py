"""提供大屏画布直接排版操作（对齐、分布、同尺寸、整理、层序，DT-07）。"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import FieldError, ValidationFailed
from platform_server.apps.dashboard.crud import node_crud
from platform_server.apps.dashboard.models import Dashboard, DashboardNode
from platform_server.apps.dashboard.schemas.authoring_ops import (
    ArrangeGeometryDeltaOut,
    ArrangeNodesIn,
    ArrangeNodesOut,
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

_MIN_ALIGN_COUNT = 2  # 对齐与同尺寸所需的最少节点数
_MIN_DISTRIBUTE_COUNT = 3  # 无固定间距等距分布所需的最少节点数
_ALIGN_OPS = frozenset(  # 六向对齐动作集合
    {
        "align_left",
        "align_right",
        "align_top",
        "align_bottom",
        "align_hcenter",
        "align_vcenter",
    }
)
_MATCH_OPS = frozenset(  # 尺寸统一动作集合
    {"match_width", "match_height", "match_both"}
)
_ZORDER_OPS = frozenset(  # 层序调整动作集合
    {"bring_to_front", "send_to_back", "bring_forward", "send_backward"}
)


@dataclass
class _NodeBox:
    """表示参与单次排版运算的可变节点矩形与层序状态。"""

    node_id: uuid.UUID
    parent_id: uuid.UUID | None
    pos_x: int
    pos_y: int
    width: int
    height: int
    z_index: int


def _fail_arrange(field: str, code: str, message: str) -> ValidationFailed:
    """构造带字段定位的画布排版校验异常。Args: field, code, message。"""
    return ValidationFailed(
        "画布排版参数不合法",
        details=(FieldError(field=field, code=code, message=message),),
    )


def _select_targets(
    payload: ArrangeNodesIn, state: DashboardState
) -> tuple[list[DashboardNode], uuid.UUID | None]:
    """解析参与排版的同父节点清单，遇到跨层选择或未知节点明确拒绝。

    Args: payload, state。
    """
    nodes_by_id = {node.id: node for node in state.nodes}
    excluded = set(payload.exclude_node_ids)
    if payload.operation == "tidy" and not payload.node_ids:
        if (
            payload.parent_id is not None
            and payload.parent_id not in nodes_by_id
        ):
            raise _fail_arrange(
                "parent_id",
                "unknown_parent_id",
                "指定的父容器节点不在当前大屏内",
            )
        targets = [
            node
            for node in state.nodes
            if node.parent_id == payload.parent_id and node.id not in excluded
        ]
        if not targets:
            raise _fail_arrange(
                "node_ids", "empty_selection", "当前层级没有可整理的目标节点"
            )
        return targets, payload.parent_id
    ordered_ids: list[uuid.UUID] = []
    seen: set[uuid.UUID] = set()
    for node_id in payload.node_ids:
        if node_id not in nodes_by_id:
            raise _fail_arrange(
                "node_ids",
                "unknown_node_id",
                f"目标节点不在当前大屏内：{node_id}",
            )
        if node_id not in excluded and node_id not in seen:
            seen.add(node_id)
            ordered_ids.append(node_id)
    if not ordered_ids:
        raise _fail_arrange(
            "node_ids", "empty_selection", "排除后没有剩余可排版的节点"
        )
    targets = [nodes_by_id[node_id] for node_id in ordered_ids]
    parents = {node.parent_id for node in targets}
    if len(parents) > 1:
        raise _fail_arrange(
            "node_ids",
            "mixed_parent_selection",
            "不支持跨父容器混合排版，请在同一层级内选择节点",
        )
    parent_id = next(iter(parents))
    if payload.parent_id is not None and payload.parent_id != parent_id:
        raise _fail_arrange(
            "parent_id",
            "parent_mismatch",
            "选中节点的父容器与请求的 parent_id 不一致",
        )
    return targets, parent_id


def _resolve_anchor(
    payload: ArrangeNodesIn,
    targets: Sequence[DashboardNode],
    parent_id: uuid.UUID | None,
    state: DashboardState,
) -> DashboardNode | None:
    """校验并返回显式指定的基准参考节点。

    Args: payload, targets, parent_id, state。
    """
    if payload.anchor_node_id is None:
        return None
    if payload.anchor_node_id in set(payload.exclude_node_ids):
        raise _fail_arrange(
            "anchor_node_id", "excluded_anchor", "基准节点不能同时在排除列表内"
        )
    anchor = next(
        (node for node in state.nodes if node.id == payload.anchor_node_id),
        None,
    )
    if anchor is None:
        raise _fail_arrange(
            "anchor_node_id", "unknown_anchor", "基准节点不在当前大屏内"
        )
    if anchor.parent_id != parent_id:
        raise _fail_arrange(
            "anchor_node_id",
            "mixed_parent_selection",
            "基准节点与目标节点不在同一父容器层级",
        )
    if all(node.id != anchor.id for node in targets):
        raise _fail_arrange(
            "anchor_node_id",
            "anchor_not_in_selection",
            "基准节点必须属于本次排版的目标节点集合",
        )
    return anchor


def _layer_bounds(
    dashboard: Dashboard,
    parent_id: uuid.UUID | None,
    state: DashboardState,
) -> tuple[int, int]:
    """计算目标排版层级的有效宽高边界。Args: dashboard, parent_id, state。"""
    if parent_id is None:
        return dashboard.design_width, dashboard.design_height
    parent = next((node for node in state.nodes if node.id == parent_id), None)
    if parent is None:
        return dashboard.design_width, dashboard.design_height
    return max(1, parent.width_px), max(1, parent.height_px)


def _align_single_box(
    box: _NodeBox,
    operation: str,
    ref_edges: tuple[int, int, int, int],
) -> None:
    """按参考边界将单个节点对齐至指定方向。Args: box, operation, ref_edges。"""
    ref_left, ref_right, ref_top, ref_bottom = ref_edges
    if operation == "align_left":
        box.pos_x = ref_left
        return
    if operation == "align_right":
        box.pos_x = ref_right - box.width
        return
    if operation == "align_hcenter":
        box.pos_x = round((ref_left + ref_right) / 2 - box.width / 2)
        return
    if operation == "align_top":
        box.pos_y = ref_top
        return
    if operation == "align_bottom":
        box.pos_y = ref_bottom - box.height
        return
    box.pos_y = round((ref_top + ref_bottom) / 2 - box.height / 2)


def _apply_align(
    boxes: Sequence[_NodeBox],
    operation: str,
    anchor: _NodeBox | None,
) -> None:
    """按基准节点或整组包围盒执行六向对齐，重复调用零偏移。

    Args: boxes, operation, anchor。
    """
    if len(boxes) < _MIN_ALIGN_COUNT:
        raise _fail_arrange(
            "node_ids", "too_few_nodes", "对齐至少需要 2 个节点"
        )
    if anchor is not None:
        ref_edges = (
            anchor.pos_x,
            anchor.pos_x + anchor.width,
            anchor.pos_y,
            anchor.pos_y + anchor.height,
        )
    else:
        ref_edges = (
            min(box.pos_x for box in boxes),
            max(box.pos_x + box.width for box in boxes),
            min(box.pos_y for box in boxes),
            max(box.pos_y + box.height for box in boxes),
        )
    for box in boxes:
        _align_single_box(box, operation, ref_edges)


def _apply_distribute(
    boxes: Sequence[_NodeBox],
    axis: str,
    gap: int | None,
    anchor: _NodeBox | None,
) -> None:
    """沿水平或垂直轴执行等距分布或固定间距排布。

    Args: boxes, axis, gap, anchor。
    """
    minimum = _MIN_ALIGN_COUNT if gap is not None else _MIN_DISTRIBUTE_COUNT
    if len(boxes) < minimum:
        raise _fail_arrange(
            "node_ids",
            "too_few_nodes",
            f"当前分布模式至少需要 {minimum} 个节点",
        )
    ordered = sorted(
        boxes,
        key=lambda box: (
            box.pos_x if axis == "x" else box.pos_y,
            box.pos_y if axis == "x" else box.pos_x,
            str(box.node_id),
        ),
    )
    if gap is not None:
        start_box = anchor if anchor is not None else ordered[0]
        cursor = start_box.pos_x if axis == "x" else start_box.pos_y
        if anchor is not None and anchor in ordered:
            ordered = [anchor, *[box for box in ordered if box is not anchor]]
        for box in ordered:
            if axis == "x":
                box.pos_x = cursor
                cursor += box.width + gap
            else:
                box.pos_y = cursor
                cursor += box.height + gap
        return
    first = ordered[0]
    last = ordered[-1]
    start = first.pos_x if axis == "x" else first.pos_y
    end = (
        (last.pos_x + last.width) if axis == "x" else (last.pos_y + last.height)
    )
    total_size = sum(
        box.width if axis == "x" else box.height for box in ordered
    )
    step_gap = (end - start - total_size) / (len(ordered) - 1)
    cursor_pos = float(start)
    for index, box in enumerate(ordered):
        if index == len(ordered) - 1:
            break
        if axis == "x":
            box.pos_x = round(cursor_pos)
            cursor_pos += box.width + step_gap
        else:
            box.pos_y = round(cursor_pos)
            cursor_pos += box.height + step_gap


def _apply_size_match(
    boxes: Sequence[_NodeBox],
    operation: str,
    anchor: _NodeBox | None,
) -> None:
    """将目标节点尺寸统一至基准节点或末位选中节点。

    Args: boxes, operation, anchor。
    """
    if len(boxes) < _MIN_ALIGN_COUNT:
        raise _fail_arrange(
            "node_ids", "too_few_nodes", "统一尺寸至少需要 2 个节点"
        )
    reference = anchor if anchor is not None else boxes[-1]
    for box in boxes:
        if operation in {"match_width", "match_both"}:
            box.width = reference.width
        if operation in {"match_height", "match_both"}:
            box.height = reference.height


def _rects_overlap(left: _NodeBox, right: _NodeBox, gap: int) -> bool:
    """判断两个矩形在附加间距后是否发生重叠。Args: left, right, gap。"""
    return (
        left.pos_x < right.pos_x + right.width + gap
        and left.pos_x + left.width + gap > right.pos_x
        and left.pos_y < right.pos_y + right.height + gap
        and left.pos_y + left.height + gap > right.pos_y
    )


def _find_tidy_slot(
    placed: Sequence[_NodeBox],
    box: _NodeBox,
    bounds: tuple[int, int],
    steps: tuple[int, int],
    gap: int,
) -> tuple[int, int]:
    """在目标边界内按步进扫描不与已排节点重叠的首个空位。

    Args: placed, box, bounds, steps, gap。
    """
    bounds_w, bounds_h = bounds
    step_x, step_y = steps
    y_pos = 0
    while y_pos + box.height <= bounds_h:
        x_pos = 0
        while x_pos + box.width <= bounds_w:
            probe = _NodeBox(
                box.node_id,
                box.parent_id,
                x_pos,
                y_pos,
                box.width,
                box.height,
                0,
            )
            if not any(_rects_overlap(probe, other, gap) for other in placed):
                return x_pos, y_pos
            x_pos += step_x
        y_pos += step_y
    max_bottom = max(
        (other.pos_y + other.height + gap for other in placed), default=0
    )
    return 0, min(max_bottom, max(0, bounds_h - box.height))


def _apply_tidy(
    boxes: Sequence[_NodeBox],
    bounds: tuple[int, int],
    steps: tuple[int, int],
    gap: int,
) -> None:
    """在指定边界内紧凑整理节点布局以消除重叠且保持幂等。

    Args: boxes, bounds, steps, gap。
    """
    ordered = sorted(
        boxes, key=lambda box: (box.pos_y, box.pos_x, str(box.node_id))
    )
    placed: list[_NodeBox] = []
    bounds_w, bounds_h = bounds
    for box in ordered:
        box.width = min(max(1, box.width), bounds_w)
        box.height = min(max(1, box.height), bounds_h)
        new_x, new_y = _find_tidy_slot(placed, box, bounds, steps, gap)
        box.pos_x = new_x
        box.pos_y = new_y
        placed.append(box)


def _apply_zorder(
    boxes: Sequence[_NodeBox],
    siblings: Sequence[DashboardNode],
    operation: str,
) -> None:
    """在同父兄弟层内调整选中节点的前后层序并归一化连续层级。

    Args: boxes, siblings, operation。
    """
    target_ids = {box.node_id for box in boxes}
    ordered = sorted(siblings, key=lambda node: (node.z_index, str(node.id)))
    ids = [node.id for node in ordered]
    if operation == "bring_to_front":
        reordered = [item for item in ids if item not in target_ids] + [
            item for item in ids if item in target_ids
        ]
    elif operation == "send_to_back":
        reordered = [item for item in ids if item in target_ids] + [
            item for item in ids if item not in target_ids
        ]
    elif operation == "bring_forward":
        reordered = list(ids)
        for index in range(len(reordered) - 2, -1, -1):
            if (
                reordered[index] in target_ids
                and reordered[index + 1] not in target_ids
            ):
                reordered[index], reordered[index + 1] = (
                    reordered[index + 1],
                    reordered[index],
                )
    else:
        reordered = list(ids)
        for index in range(1, len(reordered)):
            if (
                reordered[index] in target_ids
                and reordered[index - 1] not in target_ids
            ):
                reordered[index], reordered[index - 1] = (
                    reordered[index - 1],
                    reordered[index],
                )
    z_by_id = {node_id: index + 1 for index, node_id in enumerate(reordered)}
    for box in boxes:
        box.z_index = z_by_id[box.node_id]


def _clamp_box(box: _NodeBox, bounds: tuple[int, int]) -> None:
    """将单个节点矩形钳位在所在层级边界内。Args: box, bounds。"""
    bounds_w, bounds_h = bounds
    box.width = min(max(1, box.width), bounds_w)
    box.height = min(max(1, box.height), bounds_h)
    box.pos_x = min(max(0, box.pos_x), max(0, bounds_w - box.width))
    box.pos_y = min(max(0, box.pos_y), max(0, bounds_h - box.height))


def _is_out_of_bounds(box: _NodeBox, bounds: tuple[int, int]) -> bool:
    """判断节点矩形是否超出所在层级的宽高范围。Args: box, bounds。"""
    bounds_w, bounds_h = bounds
    return (
        box.pos_x < 0
        or box.pos_y < 0
        or box.pos_x + box.width > bounds_w
        or box.pos_y + box.height > bounds_h
    )


def _compute_arranged_boxes(
    payload: ArrangeNodesIn,
    targets: Sequence[DashboardNode],
    anchor: DashboardNode | None,
    siblings: Sequence[DashboardNode],
    bounds: tuple[int, int],
) -> list[_NodeBox]:
    """执行目标排版算法并返回更新后的节点几何列表。

    Args: payload, targets, anchor, siblings, bounds。
    """
    boxes = [
        _NodeBox(
            node_id=node.id,
            parent_id=node.parent_id,
            pos_x=node.x_px,
            pos_y=node.y_px,
            width=node.width_px,
            height=node.height_px,
            z_index=node.z_index,
        )
        for node in targets
    ]
    anchor_box = (
        next((box for box in boxes if box.node_id == anchor.id), None)
        if anchor is not None
        else None
    )
    if payload.operation in _ALIGN_OPS:
        _apply_align(boxes, payload.operation, anchor_box)
    elif payload.operation in {"distribute_x", "distribute_y"}:
        axis = "x" if payload.operation == "distribute_x" else "y"
        _apply_distribute(boxes, axis, payload.gap, anchor_box)
    elif payload.operation in _MATCH_OPS:
        _apply_size_match(boxes, payload.operation, anchor_box)
    elif payload.operation == "tidy":
        _apply_tidy(
            boxes,
            bounds,
            (payload.step_x, payload.step_y),
            payload.gap or 0,
        )
    elif payload.operation in _ZORDER_OPS:
        _apply_zorder(boxes, siblings, payload.operation)
    if payload.should_clamp_to_bounds:
        for box in boxes:
            _clamp_box(box, bounds)
    return boxes


def _build_deltas(
    boxes: Sequence[_NodeBox],
    by_id: dict[uuid.UUID, DashboardNode],
    bounds: tuple[int, int],
) -> tuple[list[ArrangeGeometryDeltaOut], list[uuid.UUID]]:
    """逐节点比较排版前后几何与层序变化并收集越界节点列表。

    Args: boxes, by_id, bounds。
    """
    deltas: list[ArrangeGeometryDeltaOut] = []
    out_of_bounds_ids: list[uuid.UUID] = []
    for box in boxes:
        node = by_id[box.node_id]
        is_changed = (
            box.pos_x != node.x_px
            or box.pos_y != node.y_px
            or box.width != node.width_px
            or box.height != node.height_px
            or box.z_index != node.z_index
        )
        is_oob = _is_out_of_bounds(box, bounds)
        if is_oob:
            out_of_bounds_ids.append(box.node_id)
        deltas.append(
            ArrangeGeometryDeltaOut(
                node_id=box.node_id,
                parent_id=box.parent_id,
                before_x=node.x_px,
                before_y=node.y_px,
                before_w=node.width_px,
                before_h=node.height_px,
                before_z_index=node.z_index,
                after_x=box.pos_x,
                after_y=box.pos_y,
                after_w=box.width,
                after_h=box.height,
                after_z_index=box.z_index,
                is_changed=is_changed,
                is_out_of_bounds=is_oob,
            )
        )
    return deltas, out_of_bounds_ids


async def arrange_nodes(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: ArrangeNodesIn,
    caller_id: uuid.UUID | None,
) -> ArrangeNodesOut:
    """执行大屏画布同层排版操作，支持预演、版本控制与自动快照。

    Args: session, dashboard_id, payload, caller_id。
    """
    dashboard = (
        await require_dashboard(session, dashboard_id)
        if payload.is_dry_run
        else await locked_dashboard(session, dashboard_id)
    )
    if not payload.is_dry_run and payload.expected_version is not None:
        require_version(dashboard, payload.expected_version)
    state = (
        DashboardState(
            nodes=await node_crud.list_by_dashboard(session, dashboard.id),
            bindings=[],
        )
        if payload.is_dry_run
        else await load_state(session, dashboard.id)
    )
    targets, parent_id = _select_targets(payload, state)
    anchor = _resolve_anchor(payload, targets, parent_id, state)
    bounds = _layer_bounds(dashboard, parent_id, state)
    siblings = [node for node in state.nodes if node.parent_id == parent_id]
    boxes = _compute_arranged_boxes(payload, targets, anchor, siblings, bounds)
    by_id = {node.id: node for node in targets}
    deltas, out_of_bounds_ids = _build_deltas(boxes, by_id, bounds)
    warnings = (
        [f"共有 {len(out_of_bounds_ids)} 个节点排版后超出当前容器/画布边界"]
        if out_of_bounds_ids
        else []
    )
    changed_count = sum(1 for delta in deltas if delta.is_changed)
    saved_version: int | None = None
    if not payload.is_dry_run:
        if changed_count > 0:
            record_snapshot(
                session,
                dashboard=dashboard,
                state=state,
                source_action="pre_edit",
                label="画布排版前自动备份",
                created_by=caller_id,
            )
            for box in boxes:
                node = by_id[box.node_id]
                node.x_px, node.y_px = box.pos_x, box.pos_y
                node.width_px, node.height_px = box.width, box.height
                node.z_index = box.z_index
            bump_version(dashboard)
            await session.flush()
        saved_version = dashboard.row_version
    return ArrangeNodesOut(
        dashboard_id=dashboard.id,
        current_version=dashboard.row_version,
        saved_version=saved_version,
        is_dry_run=payload.is_dry_run,
        operation=payload.operation,
        parent_id=parent_id,
        bounds_width=bounds[0],
        bounds_height=bounds[1],
        changed_count=changed_count,
        out_of_bounds_node_ids=out_of_bounds_ids,
        warnings=warnings,
        deltas=deltas,
    )

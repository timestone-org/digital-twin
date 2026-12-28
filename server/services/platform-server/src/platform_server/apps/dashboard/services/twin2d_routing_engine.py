"""提供 2D 端口几何解析与全障碍正交最短路径自动布线引擎（DT-10）。"""

from __future__ import annotations

import heapq
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, cast

_DEFAULT_W = 160.0  # 设备未声明尺寸时的缺省宽度
_DEFAULT_H = 110.0  # 设备未声明尺寸时的缺省高度
_PERIM_SEG = 0.25  # 矩形周长四等分单边长度
_BEND_PENALTY = 1.5  # 正交寻路转角惩罚权重（优先少拐弯）
_EPSILON = 1e-6  # 浮点坐标比较容差
_SEG_RIGHT = 1  # 矩形周长右侧边索引
_SEG_BOTTOM = 2  # 矩形周长底侧边索引
_MIN_TURN_POINTS = 2  # 折线转折点化简最少顶点数
_SIDE_NORMALS: dict[str, tuple[float, float]] = {  # 四向出线单位法线
    "top": (0.0, -1.0),
    "right": (1.0, 0.0),
    "bottom": (0.0, 1.0),
    "left": (-1.0, 0.0),
}


@dataclass(frozen=True)
class Point2d:
    """表示 2D 画布平面内的一个浮点坐标点。"""

    pos_x: float
    pos_y: float


@dataclass(frozen=True)
class BoxBounds:
    """表示带实体标识的轴对齐矩形包围盒。"""

    entity_id: str
    left: float
    top: float
    right: float
    bottom: float


@dataclass(frozen=True)
class PortEndpoint:
    """表示已解析的连线端口绝对坐标、出线方向与所属设备包围盒。"""

    entity_id: str
    port_id: str
    point: Point2d
    side: str
    box: BoxBounds


@dataclass(frozen=True)
class SceneRoutingIndex:
    """缓存 2D 管道布线所需的设备包围盒、节点与样式索引。"""

    boxes: dict[str, BoxBounds]
    nodes_by_id: dict[str, dict[str, Any]]
    styles_by_id: dict[str, dict[str, Any]]


def _as_float(value: object, default: float) -> float:
    """将有限非布尔数值转为浮点数，否则返回默认值。Args: value, default。"""
    if (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(value)
    ):
        return float(value)
    return default


def _dict_items(raw: object) -> list[dict[str, Any]]:
    """提取列表中的全部字典元素。Args: raw。"""
    if not isinstance(raw, list):
        return []
    return [
        cast(dict[str, Any], item)
        for item in cast(list[object], raw)
        if isinstance(item, dict)
    ]


def node_bounds_map(
    scene: Mapping[str, Any],
    *,
    styles_by_id: Mapping[str, dict[str, Any]] | None = None,
) -> dict[str, BoxBounds]:
    """构建 2D 场景内全部设备的轴对齐包围盒索引。Args: scene, styles_by_id。"""
    styles = (
        styles_by_id
        if styles_by_id is not None
        else {
            str(style.get("id") or ""): style
            for style in _dict_items(scene.get("styles"))
        }
    )
    boxes: dict[str, BoxBounds] = {}
    for entity in _dict_items(scene.get("nodes")):
        entity_id = str(entity.get("id") or "")
        if not entity_id:
            continue
        style = styles.get(str(entity.get("styleId") or ""))
        size = style.get("size") if isinstance(style, dict) else None
        style_w = (
            _as_float(cast(dict[str, Any], size).get("w"), _DEFAULT_W)
            if isinstance(size, dict)
            else _as_float(
                style.get("w") if isinstance(style, dict) else None, _DEFAULT_W
            )
        )
        style_h = (
            _as_float(cast(dict[str, Any], size).get("h"), _DEFAULT_H)
            if isinstance(size, dict)
            else _as_float(
                style.get("h") if isinstance(style, dict) else None, _DEFAULT_H
            )
        )
        width = _as_float(entity.get("w"), 0.0) or style_w
        height = _as_float(entity.get("h"), 0.0) or style_h
        left = _as_float(entity.get("x"), 0.0)
        top = _as_float(entity.get("y"), 0.0)
        boxes[entity_id] = BoxBounds(
            entity_id=entity_id,
            left=left,
            top=top,
            right=left + width,
            bottom=top + height,
        )
    return boxes


def build_scene_routing_index(scene: Mapping[str, Any]) -> SceneRoutingIndex:
    """一次性构建 2D 场景的节点、样式与设备包围盒查表索引。Args: scene。"""
    styles_by_id = {
        str(style.get("id") or ""): style
        for style in _dict_items(scene.get("styles"))
    }
    nodes_by_id: dict[str, dict[str, Any]] = {}
    for entity in _dict_items(scene.get("nodes")):
        entity_id = str(entity.get("id") or "")
        if entity_id and entity_id not in nodes_by_id:
            nodes_by_id[entity_id] = entity
    boxes = node_bounds_map(scene, styles_by_id=styles_by_id)
    return SceneRoutingIndex(
        boxes=boxes,
        nodes_by_id=nodes_by_id,
        styles_by_id=styles_by_id,
    )


def resolve_port_endpoint(
    scene: Mapping[str, Any],
    boxes: Mapping[str, BoxBounds],
    entity_id: str,
    port_id: str,
    *,
    nodes_by_id: Mapping[str, dict[str, Any]] | None = None,
    styles_by_id: Mapping[str, dict[str, Any]] | None = None,
) -> tuple[PortEndpoint | None, str | None]:
    """解析指定设备端口的绝对坐标与出线方向，悬空时返回错误码。

    Args: scene, boxes, entity_id, port_id, nodes_by_id, styles_by_id。
    """
    entity = (
        nodes_by_id.get(entity_id)
        if nodes_by_id is not None
        else next(
            (
                item
                for item in _dict_items(scene.get("nodes"))
                if str(item.get("id") or "") == entity_id
            ),
            None,
        )
    )
    box = boxes.get(entity_id)
    if entity is None or box is None:
        return None, "dangling_node"
    styles = (
        styles_by_id
        if styles_by_id is not None
        else {
            str(style.get("id") or ""): style
            for style in _dict_items(scene.get("styles"))
        }
    )
    style = styles.get(str(entity.get("styleId") or ""))
    ports = [
        *(_dict_items(style.get("ports")) if isinstance(style, dict) else ()),
        *_dict_items(entity.get("ports")),
    ]
    port = next(
        (item for item in ports if str(item.get("id") or "") == port_id), None
    )
    if port is None:
        return None, "dangling_port"
    point, side = _port_geometry(box, port)
    return (
        PortEndpoint(
            entity_id=entity_id,
            port_id=port_id,
            point=point,
            side=side,
            box=box,
        ),
        None,
    )


def _port_geometry(
    box: BoxBounds, port: Mapping[str, Any]
) -> tuple[Point2d, str]:
    """按周长参数或相对比例计算端口落点及外法线边缘方向。Args: box, port。"""
    width = box.right - box.left
    height = box.bottom - box.top
    raw_at = port.get("at")
    at_map = cast(dict[str, Any], raw_at) if isinstance(raw_at, dict) else {}
    kind = str(at_map.get("kind") or "rel")
    declared_side = str(port.get("side") or "auto")
    if kind == "perim":
        perim = _as_float(at_map.get("t"), 0.0) % 1.0
        seg = int(perim // _PERIM_SEG)
        local = (perim - seg * _PERIM_SEG) / _PERIM_SEG
        if seg == 0:
            point, auto_side = (
                Point2d(box.left + width * local, box.top),
                "top",
            )
        elif seg == _SEG_RIGHT:
            point, auto_side = (
                Point2d(box.right, box.top + height * local),
                "right",
            )
        elif seg == _SEG_BOTTOM:
            point, auto_side = (
                Point2d(box.left + width * (1.0 - local), box.bottom),
                "bottom",
            )
        else:
            point, auto_side = (
                Point2d(box.left, box.top + height * (1.0 - local)),
                "left",
            )
        side = declared_side if declared_side in _SIDE_NORMALS else auto_side
        return point, side
    rel_x = min(max(_as_float(at_map.get("x"), 0.5), 0.0), 1.0)
    rel_y = min(max(_as_float(at_map.get("y"), 0.5), 0.0), 1.0)
    point = Point2d(box.left + width * rel_x, box.top + height * rel_y)
    if declared_side in _SIDE_NORMALS:
        return point, declared_side
    distances = {
        "top": rel_y * height,
        "right": (1.0 - rel_x) * width,
        "bottom": (1.0 - rel_y) * height,
        "left": rel_x * width,
    }
    return point, min(distances, key=lambda key: distances[key])


def inflate_box(box: BoxBounds, margin: float) -> BoxBounds:
    """将矩形包围盒四边按给定留白外扩。Args: box, margin。"""
    return BoxBounds(
        entity_id=box.entity_id,
        left=box.left - margin,
        top=box.top - margin,
        right=box.right + margin,
        bottom=box.bottom + margin,
    )


def point_inside(point: Point2d, box: BoxBounds) -> bool:
    """判断点是否严格落于矩形包围盒内部。Args: point, box。"""
    return (
        box.left + _EPSILON < point.pos_x < box.right - _EPSILON
        and box.top + _EPSILON < point.pos_y < box.bottom - _EPSILON
    )


def segment_crosses_box(start: Point2d, end: Point2d, box: BoxBounds) -> bool:
    """判断正交或斜线段是否穿过矩形包围盒内部。Args: start, end, box。"""
    if abs(start.pos_x - end.pos_x) <= _EPSILON:
        low_y, high_y = min(start.pos_y, end.pos_y), max(start.pos_y, end.pos_y)
        return (
            box.left + _EPSILON < start.pos_x < box.right - _EPSILON
            and low_y < box.bottom - _EPSILON
            and high_y > box.top + _EPSILON
        )
    if abs(start.pos_y - end.pos_y) <= _EPSILON:
        low_x, high_x = min(start.pos_x, end.pos_x), max(start.pos_x, end.pos_x)
        return (
            box.top + _EPSILON < start.pos_y < box.bottom - _EPSILON
            and low_x < box.right - _EPSILON
            and high_x > box.left + _EPSILON
        )
    return _slanted_segment_crosses_box(start, end, box)


def _slanted_segment_crosses_box(
    start: Point2d, end: Point2d, box: BoxBounds
) -> bool:
    """使用 Liang-Barsky 算法判断任意斜线段是否与矩形内部相交。

    Args: start, end, box。
    """
    delta_x = end.pos_x - start.pos_x
    delta_y = end.pos_y - start.pos_y
    t_min, t_max = 0.0, 1.0
    for proj, dist in (
        (-delta_x, start.pos_x - box.left),
        (delta_x, box.right - start.pos_x),
        (-delta_y, start.pos_y - box.top),
        (delta_y, box.bottom - start.pos_y),
    ):
        if abs(proj) <= _EPSILON:
            if dist <= _EPSILON:
                return False
            continue
        ratio = dist / proj
        if proj < 0:
            t_min = max(t_min, ratio)
        else:
            t_max = min(t_max, ratio)
        if t_min >= t_max - _EPSILON:
            return False
    return True


def crossed_obstacle_ids(
    polyline: Sequence[Point2d],
    boxes: Mapping[str, BoxBounds],
    endpoint_ids: frozenset[str],
) -> list[str]:
    """检测折线是否穿过任意非端点设备包围盒，返回被穿过的设备标识。

    Args: polyline, boxes, endpoint_ids。
    """
    hit: set[str] = set()
    for index in range(len(polyline) - 1):
        seg_start, seg_end = polyline[index], polyline[index + 1]
        for entity_id, box in boxes.items():
            if entity_id in endpoint_ids:
                continue
            if segment_crosses_box(seg_start, seg_end, box):
                hit.add(entity_id)
    return sorted(hit)


def _lead_point(endpoint: PortEndpoint, clearance: float) -> Point2d:
    """计算端口沿外法线延伸至设备安全留白处的引出点。

    Args: endpoint, clearance。
    """
    norm_x, norm_y = _SIDE_NORMALS[endpoint.side]
    if endpoint.side == "left":
        return Point2d(
            min(
                endpoint.box.left - clearance, endpoint.point.pos_x - clearance
            ),
            endpoint.point.pos_y,
        )
    if endpoint.side == "right":
        return Point2d(
            max(
                endpoint.box.right + clearance,
                endpoint.point.pos_x + clearance,
            ),
            endpoint.point.pos_y,
        )
    if endpoint.side == "top":
        return Point2d(
            endpoint.point.pos_x,
            min(endpoint.box.top - clearance, endpoint.point.pos_y - clearance),
        )
    return Point2d(
        endpoint.point.pos_x + norm_x * clearance,
        max(
            endpoint.box.bottom + clearance,
            endpoint.point.pos_y + norm_y * clearance,
        ),
    )


def _route_leg(
    start: Point2d,
    end: Point2d,
    obstacles: Sequence[BoxBounds],
) -> list[Point2d] | None:
    """在 Hanan 网格上用 Dijkstra 求解两点间避开全部障碍的最短正交路径。

    Args: start, end, obstacles。
    """
    if any(
        point_inside(start, box) or point_inside(end, box) for box in obstacles
    ):
        return None
    if (
        abs(start.pos_x - end.pos_x) <= _EPSILON
        and abs(start.pos_y - end.pos_y) <= _EPSILON
    ):
        return [start]
    grid_xs = sorted(
        {
            round(start.pos_x, 2),
            round(end.pos_x, 2),
            *(round(box.left, 2) for box in obstacles),
            *(round(box.right, 2) for box in obstacles),
        }
    )
    grid_ys = sorted(
        {
            round(start.pos_y, 2),
            round(end.pos_y, 2),
            *(round(box.top, 2) for box in obstacles),
            *(round(box.bottom, 2) for box in obstacles),
        }
    )
    x_index = {coord: index for index, coord in enumerate(grid_xs)}
    y_index = {coord: index for index, coord in enumerate(grid_ys)}
    start_node = (
        x_index[round(start.pos_x, 2)],
        y_index[round(start.pos_y, 2)],
    )
    end_node = (x_index[round(end.pos_x, 2)], y_index[round(end.pos_y, 2)])
    return _dijkstra_grid(grid_xs, grid_ys, start_node, end_node, obstacles)


def _dijkstra_grid(
    grid_xs: Sequence[float],
    grid_ys: Sequence[float],
    start_node: tuple[int, int],
    end_node: tuple[int, int],
    obstacles: Sequence[BoxBounds],
) -> list[Point2d] | None:
    """在离散正交网格上执行带拐角惩罚的最短路径搜索。

    Args: grid_xs, grid_ys, start_node, end_node, obstacles。
    """
    heap: list[tuple[float, int, int, int]] = [
        (0.0, start_node[0], start_node[1], -1)
    ]
    best: dict[tuple[int, int, int], float] = {
        (start_node[0], start_node[1], -1): 0.0
    }
    parent: dict[tuple[int, int, int], tuple[int, int, int]] = {}
    goal_state: tuple[int, int, int] | None = None
    while heap:
        cost, col, row, direction = heapq.heappop(heap)
        if cost > best.get((col, row, direction), math.inf) + _EPSILON:
            continue
        if (col, row) == end_node:
            goal_state = (col, row, direction)
            break
        current_point = Point2d(grid_xs[col], grid_ys[row])
        for next_dir, (step_col, step_row) in enumerate(
            ((1, 0), (-1, 0), (0, 1), (0, -1))
        ):
            next_col, next_row = col + step_col, row + step_row
            if not (
                0 <= next_col < len(grid_xs) and 0 <= next_row < len(grid_ys)
            ):
                continue
            next_point = Point2d(grid_xs[next_col], grid_ys[next_row])
            if any(
                point_inside(next_point, box)
                or segment_crosses_box(current_point, next_point, box)
                for box in obstacles
            ):
                continue
            step_len = abs(next_point.pos_x - current_point.pos_x) + abs(
                next_point.pos_y - current_point.pos_y
            )
            bend = _BEND_PENALTY if direction not in (-1, next_dir) else 0.0
            next_cost = cost + step_len + bend
            state = (next_col, next_row, next_dir)
            if next_cost < best.get(state, math.inf) - _EPSILON:
                best[state] = next_cost
                parent[state] = (col, row, direction)
                heapq.heappush(heap, (next_cost, next_col, next_row, next_dir))
    if goal_state is None:
        return None
    path: list[Point2d] = []
    cursor: tuple[int, int, int] | None = goal_state
    while cursor is not None:
        path.append(Point2d(grid_xs[cursor[0]], grid_ys[cursor[1]]))
        cursor = parent.get(cursor)
    path.reverse()
    return path


def simplify_turns(
    points: Sequence[Point2d],
    *,
    protected: frozenset[tuple[float, float]] = frozenset(),
) -> list[Point2d]:
    """移除正交折线中共线冗余中间顶点，同时无条件保留受保护固定途经点。

    Args: points, protected。
    """
    if len(points) <= _MIN_TURN_POINTS:
        return list(points)
    result: list[Point2d] = [points[0]]
    for index in range(1, len(points) - 1):
        prev_point = result[-1]
        cur_point = points[index]
        next_point = points[index + 1]
        is_protected = (
            round(cur_point.pos_x, 2),
            round(cur_point.pos_y, 2),
        ) in protected
        same_x = (
            abs(prev_point.pos_x - cur_point.pos_x) <= _EPSILON
            and abs(cur_point.pos_x - next_point.pos_x) <= _EPSILON
        )
        same_y = (
            abs(prev_point.pos_y - cur_point.pos_y) <= _EPSILON
            and abs(cur_point.pos_y - next_point.pos_y) <= _EPSILON
        )
        if is_protected or not (same_x or same_y):
            result.append(cur_point)
    result.append(points[-1])
    return result


def route_orthogonal_pipe(
    start: PortEndpoint,
    end: PortEndpoint,
    boxes: Mapping[str, BoxBounds],
    *,
    pinned_waypoints: Sequence[Point2d] = (),
    clearance_px: float = 12.0,
) -> tuple[list[Point2d], bool]:
    """求解端口间经可选固定途经点且避开所有设备盒的正交途径点列表。

    Args: start, end, boxes, pinned_waypoints, clearance_px。
    """
    obstacles = [inflate_box(box, clearance_px) for box in boxes.values()]
    start_lead = _lead_point(start, clearance_px)
    end_lead = _lead_point(end, clearance_px)
    waypoints_chain = [start_lead, *pinned_waypoints, end_lead]
    stitched: list[Point2d] = [start.point]
    for index in range(len(waypoints_chain) - 1):
        leg = _route_leg(
            waypoints_chain[index], waypoints_chain[index + 1], obstacles
        )
        if leg is None:
            return [], False
        stitched.extend(leg if index == 0 else leg[1:])
    stitched.append(end.point)
    protected = frozenset(
        (round(point.pos_x, 2), round(point.pos_y, 2))
        for point in pinned_waypoints
    )
    simplified = simplify_turns(stitched, protected=protected)
    return simplified[1:-1], True

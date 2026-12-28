"""提供 2D 端口管道创建、修改、避障自动布线与路线诊断服务（DT-10）。"""

from __future__ import annotations

import math
import uuid
from collections.abc import Mapping, Sequence
from copy import deepcopy
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from lib.errors import FieldError, ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.crud import node_crud
from platform_server.apps.dashboard.models import Dashboard, DashboardNode
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dPipeDiffOut,
    Twin2dPipeIn,
    Twin2dPipeIssueOut,
    Twin2dPipeOut,
)
from platform_server.apps.dashboard.services.binding_remap import (
    apply_db_binding_remap,
    plan_binding_remap,
    snapshots_from_models,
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
from platform_server.apps.dashboard.services.twin2d_routing_engine import (
    Point2d,
    PortEndpoint,
    SceneRoutingIndex,
    build_scene_routing_index,
    crossed_obstacle_ids,
    resolve_port_endpoint,
    route_orthogonal_pipe,
)

_DEFAULT_CANVAS_W = 1920.0  # 2D 场景缺省画布宽度
_DEFAULT_CANVAS_H = 1080.0  # 2D 场景缺省画布高度


def _fail_pipe(field: str, code: str, message: str) -> ValidationFailed:
    """构造带字段定位的 2D 管道布线校验异常。Args: field, code, message。"""
    return ValidationFailed(
        "2D 管道连接与布线参数不合法",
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


def _extract_waypoints(edge: Mapping[str, Any]) -> list[dict[str, float]]:
    """读取连线当前的途经点坐标字典列表。Args: edge。"""
    result: list[dict[str, float]] = []
    for item in _dict_items(edge.get("waypoints")):
        raw_x, raw_y = item.get("x"), item.get("y")
        if (
            not isinstance(raw_x, bool)
            and isinstance(raw_x, (int, float))
            and not isinstance(raw_y, bool)
            and isinstance(raw_y, (int, float))
            and math.isfinite(raw_x)
            and math.isfinite(raw_y)
        ):
            result.append(
                {"x": round(float(raw_x), 2), "y": round(float(raw_y), 2)}
            )
    return result


def _extract_pinned_points(
    edge: Mapping[str, Any], payload: Twin2dPipeIn
) -> list[Point2d]:
    """提取需保留的固定途经点（显式入参优先，其次读边上已有 pinned 标记）。

    Args: edge, payload。
    """
    if payload.pinned_waypoints is not None:
        return [
            Point2d(round(item.pos_x, 2), round(item.pos_y, 2))
            for item in payload.pinned_waypoints
            if item.is_pinned
        ]
    pinned: list[Point2d] = []
    for item in _dict_items(edge.get("waypoints")):
        if item.get("pinned") is True:
            raw_x, raw_y = item.get("x"), item.get("y")
            if (
                not isinstance(raw_x, bool)
                and isinstance(raw_x, (int, float))
                and not isinstance(raw_y, bool)
                and isinstance(raw_y, (int, float))
            ):
                pinned.append(
                    Point2d(round(float(raw_x), 2), round(float(raw_y), 2))
                )
    return pinned


def _serialize_waypoints(
    points: Sequence[Point2d], pinned: Sequence[Point2d]
) -> list[dict[str, Any]]:
    """将途径点序列序列化为 twin2d 连线 waypoints 列表并保留固定标记。

    Args: points, pinned。
    """
    pinned_keys = {
        (round(point.pos_x, 2), round(point.pos_y, 2)) for point in pinned
    }
    serialized: list[dict[str, Any]] = []
    for point in points:
        coord_x, coord_y = round(point.pos_x, 2), round(point.pos_y, 2)
        entry: dict[str, Any] = {"x": coord_x, "y": coord_y}
        if (coord_x, coord_y) in pinned_keys:
            entry["pinned"] = True
        serialized.append(entry)
    return serialized


def _canvas_bounds(scene: Mapping[str, Any]) -> tuple[float, float]:
    """读取 2D 场景画布宽高。Args: scene。"""
    canvas = scene.get("canvas")
    if not isinstance(canvas, dict):
        return _DEFAULT_CANVAS_W, _DEFAULT_CANVAS_H
    typed = cast(dict[str, Any], canvas)
    raw_w, raw_h = typed.get("width"), typed.get("height")
    width = (
        float(raw_w)
        if not isinstance(raw_w, bool) and isinstance(raw_w, (int, float))
        else _DEFAULT_CANVAS_W
    )
    height = (
        float(raw_h)
        if not isinstance(raw_h, bool) and isinstance(raw_h, (int, float))
        else _DEFAULT_CANVAS_H
    )
    return width, height


def _edge_refs(
    edge: Mapping[str, Any],
) -> tuple[str, str, str, str, str]:
    """提取单条管道的标识及起终点设备与端口引用。Args: edge。"""
    edge_id = str(edge.get("id") or "")
    from_map = cast(dict[str, Any], edge.get("from") or {})
    to_map = cast(dict[str, Any], edge.get("to") or {})
    return (
        edge_id,
        str(from_map.get("nodeId") or ""),
        str(from_map.get("portId") or ""),
        str(to_map.get("nodeId") or ""),
        str(to_map.get("portId") or ""),
    )


def _resolve_edge_endpoints(
    scene: Mapping[str, Any],
    scene_index: SceneRoutingIndex,
    refs: tuple[str, str, str, str, str],
) -> tuple[PortEndpoint | None, PortEndpoint | None, list[Twin2dPipeIssueOut]]:
    """解析管道两端端口几何并收集悬空错误。

    Args: scene, scene_index, refs。
    """
    edge_id, from_id, from_port, to_id, to_port = refs
    issues: list[Twin2dPipeIssueOut] = []
    start_endpoint, start_error = resolve_port_endpoint(
        scene,
        scene_index.boxes,
        from_id,
        from_port,
        nodes_by_id=scene_index.nodes_by_id,
        styles_by_id=scene_index.styles_by_id,
    )
    end_endpoint, end_error = resolve_port_endpoint(
        scene,
        scene_index.boxes,
        to_id,
        to_port,
        nodes_by_id=scene_index.nodes_by_id,
        styles_by_id=scene_index.styles_by_id,
    )
    if start_error is not None:
        issues.append(
            Twin2dPipeIssueOut(
                edge_id=edge_id,
                level="error",
                code=cast(Any, start_error),
                message=f"起点引用无效：{from_id}.{from_port}",
            )
        )
    if end_error is not None:
        issues.append(
            Twin2dPipeIssueOut(
                edge_id=edge_id,
                level="error",
                code=cast(Any, end_error),
                message=f"终点引用无效：{to_id}.{to_port}",
            )
        )
    return start_endpoint, end_endpoint, issues


def _inspect_single_edge(
    scene: Mapping[str, Any],
    scene_index: SceneRoutingIndex,
    edge: Mapping[str, Any],
    clearance_px: float,
    *,
    endpoints: tuple[PortEndpoint, PortEndpoint] | None = None,
    should_check_reachability: bool = True,
) -> list[Twin2dPipeIssueOut]:
    """对单条管道执行悬空引用、穿障、越界与可达性诊断。

    Args: scene, scene_index, edge, clearance_px, endpoints,
        should_check_reachability。
    """
    refs = _edge_refs(edge)
    edge_id, from_id, _, to_id, _ = refs
    if endpoints is not None:
        start_endpoint, end_endpoint = endpoints
        issues: list[Twin2dPipeIssueOut] = []
    else:
        start_endpoint, end_endpoint, issues = _resolve_edge_endpoints(
            scene, scene_index, refs
        )
        if start_endpoint is None or end_endpoint is None:
            return issues
    waypoints = [
        Point2d(item["x"], item["y"]) for item in _extract_waypoints(edge)
    ]
    canvas_w, canvas_h = _canvas_bounds(scene)
    if any(
        point.pos_x < 0
        or point.pos_y < 0
        or point.pos_x > canvas_w
        or point.pos_y > canvas_h
        for point in waypoints
    ):
        issues.append(
            Twin2dPipeIssueOut(
                edge_id=edge_id,
                level="warn",
                code="waypoint_out_of_canvas",
                message="管道途经点超出 2D 画布范围",
            )
        )
    polyline = [start_endpoint.point, *waypoints, end_endpoint.point]
    crossed = crossed_obstacle_ids(
        polyline, scene_index.boxes, frozenset({from_id, to_id})
    )
    if crossed:
        issues.append(
            Twin2dPipeIssueOut(
                edge_id=edge_id,
                level="error",
                code="obstacle_crossing",
                obstacle_entity_ids=crossed,
                message=f"管道穿过其他设备：{', '.join(crossed)}",
            )
        )
    if should_check_reachability:
        _, is_routable = route_orthogonal_pipe(
            start_endpoint,
            end_endpoint,
            scene_index.boxes,
            clearance_px=clearance_px,
        )
        if not is_routable:
            issues.append(
                Twin2dPipeIssueOut(
                    edge_id=edge_id,
                    level="error",
                    code="unroutable",
                    message="当前避障留白下找不到可用正交绕行路径",
                )
            )
    return issues


def _build_pipe_diff(
    refs: tuple[str, str, str, str, str],
    before: list[dict[str, float]],
    after: list[dict[str, float]],
    *,
    preserved_pinned_count: int,
    is_routable: bool,
) -> Twin2dPipeDiffOut:
    """构造单条管道重布线前后的途经点差异模型。

    Args: refs, before, after, preserved_pinned_count, is_routable。
    """
    edge_id, from_id, from_port, to_id, to_port = refs
    return Twin2dPipeDiffOut(
        edge_id=edge_id,
        from_entity_id=from_id,
        from_port_id=from_port,
        to_entity_id=to_id,
        to_port_id=to_port,
        before_waypoints=before,
        after_waypoints=after,
        preserved_pinned_count=preserved_pinned_count,
        is_routable=is_routable,
        is_changed=after != before,
    )


def _append_unroutable_issue(
    issues: list[Twin2dPipeIssueOut],
    edge_id: str,
    *,
    has_pinned: bool,
) -> None:
    """在自动布线失败且尚未记录不可达问题时追加对应错误提示。

    Args: issues, edge_id, has_pinned。
    """
    if any(item.code == "unroutable" for item in issues):
        return
    message = (
        "包含固定途经点时找不到无碰撞正交路径"
        if has_pinned
        else "当前避障留白下找不到可用正交绕行路径"
    )
    issues.append(
        Twin2dPipeIssueOut(
            edge_id=edge_id,
            level="error",
            code="unroutable",
            message=message,
        )
    )


def _route_edge_in_place(
    scene: Mapping[str, Any],
    scene_index: SceneRoutingIndex,
    edge: dict[str, Any],
    payload: Twin2dPipeIn,
    *,
    endpoints: tuple[PortEndpoint, PortEndpoint] | None = None,
) -> tuple[Twin2dPipeDiffOut, list[Twin2dPipeIssueOut]]:
    """对单条管道执行避障重布线，保留端口、流向与固定途经点并返回差异。

    Args: scene, scene_index, edge, payload, endpoints。
    """
    refs = _edge_refs(edge)
    before = _extract_waypoints(edge)
    pinned = _extract_pinned_points(edge, payload)
    if endpoints is not None:
        start_endpoint, end_endpoint = endpoints
        ep_issues: list[Twin2dPipeIssueOut] = []
    else:
        start_endpoint, end_endpoint, ep_issues = _resolve_edge_endpoints(
            scene, scene_index, refs
        )
    if ep_issues or start_endpoint is None or end_endpoint is None:
        return (
            _build_pipe_diff(
                refs,
                before,
                before,
                preserved_pinned_count=len(pinned),
                is_routable=False,
            ),
            ep_issues,
        )
    is_routable = True
    if payload.should_auto_route:
        routed_points, is_routable = route_orthogonal_pipe(
            start_endpoint,
            end_endpoint,
            scene_index.boxes,
            pinned_waypoints=pinned,
            clearance_px=payload.clearance_px,
        )
        if is_routable:
            edge["waypoints"] = _serialize_waypoints(routed_points, pinned)
    elif payload.pinned_waypoints is not None:
        edge["waypoints"] = _serialize_waypoints(pinned, pinned)
    after = _extract_waypoints(edge)
    should_check_reachability = (not payload.should_auto_route) or (
        bool(pinned) and not is_routable
    )
    issues = _inspect_single_edge(
        scene,
        scene_index,
        edge,
        payload.clearance_px,
        endpoints=(start_endpoint, end_endpoint),
        should_check_reachability=should_check_reachability,
    )
    if not is_routable:
        _append_unroutable_issue(issues, refs[0], has_pinned=bool(pinned))
    return (
        _build_pipe_diff(
            refs,
            before,
            after,
            preserved_pinned_count=len(pinned),
            is_routable=is_routable,
        ),
        issues,
    )


def _select_target_edges(
    edges: list[dict[str, Any]], payload: Twin2dPipeIn
) -> list[dict[str, Any]]:
    """按显式边 ID 或已移动设备列表筛选受影响管道集合。Args: edges, payload。"""
    if payload.edge_ids:
        wanted = set(payload.edge_ids)
        return [edge for edge in edges if str(edge.get("id") or "") in wanted]
    if payload.moved_entity_ids:
        moved = set(payload.moved_entity_ids)
        return [
            edge
            for edge in edges
            if str(
                cast(dict[str, Any], edge.get("from") or {}).get("nodeId") or ""
            )
            in moved
            or str(
                cast(dict[str, Any], edge.get("to") or {}).get("nodeId") or ""
            )
            in moved
        ]
    return list(edges)


def _create_edge(
    scene: dict[str, Any],
    scene_index: SceneRoutingIndex,
    edges: list[dict[str, Any]],
    payload: Twin2dPipeIn,
) -> tuple[dict[str, Any], str, tuple[PortEndpoint, PortEndpoint]]:
    """校验端口并向 2D 场景追加新管道条目。

    Args: scene, scene_index, edges, payload。
    """
    edge_id = payload.edge_id or f"edge_{uuid7().hex[:8]}"
    if any(str(item.get("id") or "") == edge_id for item in edges):
        raise _fail_pipe(
            "edge_id", "duplicate_edge_id", f"管道标识已存在：{edge_id}"
        )
    from_endpoint, from_error = resolve_port_endpoint(
        scene,
        scene_index.boxes,
        str(payload.from_entity_id),
        str(payload.from_port_id),
        nodes_by_id=scene_index.nodes_by_id,
        styles_by_id=scene_index.styles_by_id,
    )
    to_endpoint, to_error = resolve_port_endpoint(
        scene,
        scene_index.boxes,
        str(payload.to_entity_id),
        str(payload.to_port_id),
        nodes_by_id=scene_index.nodes_by_id,
        styles_by_id=scene_index.styles_by_id,
    )
    if from_error is not None or from_endpoint is None:
        raise _fail_pipe(
            "from_port_id",
            from_error or "dangling_port",
            "起点设备或端口不存在",
        )
    if to_error is not None or to_endpoint is None:
        raise _fail_pipe(
            "to_port_id",
            to_error or "dangling_port",
            "终点设备或端口不存在",
        )
    new_edge: dict[str, Any] = {
        "id": edge_id,
        "styleId": payload.style_id or "pipe_default",
        "route": payload.route or "ortho",
        "from": {
            "nodeId": payload.from_entity_id,
            "portId": payload.from_port_id,
        },
        "to": {
            "nodeId": payload.to_entity_id,
            "portId": payload.to_port_id,
        },
        "waypoints": [],
    }
    if payload.accent is not None:
        new_edge["accent"] = payload.accent
    if payload.label is not None:
        new_edge["label"] = payload.label
    edges.append(new_edge)
    return new_edge, edge_id, (from_endpoint, to_endpoint)


def _update_edge_endpoint(
    edge: dict[str, Any],
    side_key: str,
    entity_id: str | None,
    port_id: str | None,
) -> None:
    """按需更新单条管道某一端的设备与端口引用。

    Args: edge, side_key, entity_id, port_id。
    """
    if not entity_id and not port_id:
        return
    endpoint_map = dict(cast(dict[str, Any], edge.get(side_key) or {}))
    if entity_id:
        endpoint_map["nodeId"] = entity_id
    if port_id:
        endpoint_map["portId"] = port_id
    edge[side_key] = endpoint_map


def _create_or_update_edge(
    scene: dict[str, Any],
    scene_index: SceneRoutingIndex,
    edges: list[dict[str, Any]],
    payload: Twin2dPipeIn,
) -> tuple[
    dict[str, Any], str | None, tuple[PortEndpoint, PortEndpoint] | None
]:
    """创建或定位并更新单条管道对象基础字段。

    Args: scene, scene_index, edges, payload。
    """
    if payload.action == "create":
        return _create_edge(scene, scene_index, edges, payload)
    edge = next(
        (
            item
            for item in edges
            if str(item.get("id") or "") == payload.edge_id
        ),
        None,
    )
    if edge is None:
        raise _fail_pipe(
            "edge_id", "unknown_edge_id", f"找不到管道：{payload.edge_id}"
        )
    _update_edge_endpoint(
        edge, "from", payload.from_entity_id, payload.from_port_id
    )
    _update_edge_endpoint(edge, "to", payload.to_entity_id, payload.to_port_id)
    for key, value in (
        ("styleId", payload.style_id),
        ("route", payload.route),
        ("accent", payload.accent),
        ("label", payload.label),
    ):
        if value is not None:
            edge[key] = value
    return edge, None, None


def _validate_pipe_node(
    node: DashboardNode | None,
) -> tuple[DashboardNode, dict[str, Any], dict[str, Any]]:
    """校验目标 2D 节点并构造用于管道操作的配置副本。Args: node。"""
    if node is None:
        raise _fail_pipe("node_id", "unknown_node_id", "目标节点不在当前大屏内")
    if node.module_type != "twin-2d-view":
        raise _fail_pipe(
            "node_id", "unsupported_module", "仅 twin-2d-view 节点支持管道布线"
        )
    previous_config = node.config_json or {}
    next_config = deepcopy(previous_config)
    if not isinstance(next_config.get("twin2d"), dict):
        raise _fail_pipe(
            "node_id", "missing_twin2d", "节点缺少 twin2d 配置文档"
        )
    return node, previous_config, next_config


async def _load_pipe_target(
    session: AsyncSession,
    dashboard_id: uuid.UUID,
    payload: Twin2dPipeIn,
) -> tuple[
    Dashboard,
    DashboardState | None,
    DashboardNode,
    dict[str, Any],
    dict[str, Any],
]:
    """按只读或落库模式加载 2D 管道布线所需的大屏与目标节点配置。

    Args: session, dashboard_id, payload。
    """
    is_read_only = payload.action == "inspect" or payload.is_dry_run
    if is_read_only:
        dashboard = await require_dashboard(session, dashboard_id)
        raw_node = await node_crud.get_in_dashboard(
            session, dashboard.id, payload.node_id
        )
        node, previous_config, next_config = _validate_pipe_node(raw_node)
        return dashboard, None, node, previous_config, next_config
    dashboard = await locked_dashboard(session, dashboard_id)
    if payload.expected_version is not None:
        require_version(dashboard, payload.expected_version)
    state = await load_state(session, dashboard.id)
    raw_node = next(
        (item for item in state.nodes if item.id == payload.node_id), None
    )
    node, previous_config, next_config = _validate_pipe_node(raw_node)
    return dashboard, state, node, previous_config, next_config


async def _persist_pipe_changes(
    session: AsyncSession,
    dashboard: Dashboard,
    state: DashboardState,
    node: DashboardNode,
    configs: tuple[dict[str, Any], dict[str, Any]],
    caller_id: uuid.UUID | None,
) -> int:
    """持久化管道变更与关联绑定重映射，自动留存前序快照并递增版本。

    Args: session, dashboard, state, node, configs, caller_id。
    """
    previous_config, next_config = configs
    node_bindings = list(state.bindings_of(node.id))
    remap_plan = plan_binding_remap(
        node.module_type,
        previous_config,
        next_config,
        snapshots_from_models(node_bindings),
    )
    record_snapshot(
        session,
        dashboard=dashboard,
        state=state,
        source_action="pre_edit",
        label="2D 管道布线前自动备份",
        created_by=caller_id,
    )
    node.config_json = next_config
    if hasattr(node, "_sa_instance_state"):
        flag_modified(node, "config_json")
    if remap_plan.has_changes:
        await apply_db_binding_remap(session, node_bindings, remap_plan)
    bump_version(dashboard)
    await session.flush()
    return dashboard.row_version


async def manage_twin2d_pipes(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: Twin2dPipeIn,
    caller_id: uuid.UUID | None,
) -> Twin2dPipeOut:
    """执行 2D 端口管道创建、修改、避障重布线与路线诊断。

    Args: session, dashboard_id, payload, caller_id。
    """
    dashboard, state, node, previous_config, next_config = (
        await _load_pipe_target(session, dashboard_id, payload)
    )
    scene = cast(dict[str, Any], next_config["twin2d"])
    edges = _dict_items(scene.get("edges"))
    scene["edges"] = edges
    scene_index = build_scene_routing_index(scene)
    created_edge_id: str | None = None
    diffs: list[Twin2dPipeDiffOut] = []
    issues: list[Twin2dPipeIssueOut] = []
    if payload.action == "inspect":
        for edge in _select_target_edges(edges, payload):
            issues.extend(
                _inspect_single_edge(
                    scene, scene_index, edge, payload.clearance_px
                )
            )
    elif payload.action in {"create", "update"}:
        edge, created_edge_id, created_endpoints = _create_or_update_edge(
            scene, scene_index, edges, payload
        )
        diff, edge_issues = _route_edge_in_place(
            scene, scene_index, edge, payload, endpoints=created_endpoints
        )
        diffs.append(diff)
        issues.extend(edge_issues)
    else:
        for edge in _select_target_edges(edges, payload):
            diff, edge_issues = _route_edge_in_place(
                scene, scene_index, edge, payload
            )
            diffs.append(diff)
            issues.extend(edge_issues)
    changed_count = (
        len(diffs)
        if created_edge_id is not None or payload.action == "update"
        else sum(1 for item in diffs if item.is_changed)
    )
    saved_version: int | None = None
    if state is not None:
        saved_version = (
            await _persist_pipe_changes(
                session,
                dashboard,
                state,
                node,
                (previous_config, next_config),
                caller_id,
            )
            if changed_count > 0
            else dashboard.row_version
        )
    return Twin2dPipeOut(
        dashboard_id=dashboard.id,
        node_id=node.id,
        action=payload.action,
        current_version=dashboard.row_version,
        saved_version=saved_version,
        is_dry_run=state is None,
        created_edge_id=created_edge_id,
        changed_edge_count=changed_count,
        route_diffs=diffs,
        issues=issues,
        warnings=[item.message for item in issues],
    )

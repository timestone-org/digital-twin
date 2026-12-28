"""验证 R25a 批量绑点单遍解析/查库合并（F-137）与 2D 管道布线优化（F-138）。"""

from __future__ import annotations

import uuid
from contextlib import AbstractAsyncContextManager
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.utils.ids import uuid7
from platform_server.apps.collect.services.point_catalog import (
    DatabasePointCatalog,
    PointSpec,
)
from platform_server.apps.dashboard.errors import BindingSourceInvalid
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.batch_bindings import (
    BatchBindingApplyIn,
    BatchBindingPlanIn,
    BatchBindingTargetIn,
    BindingCandidateIn,
)
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dPipeIn,
    Twin2dWaypointIn,
)
from platform_server.apps.dashboard.services import (
    batch_binding_planner,
    batch_binding_service,
    twin2d_pipe_service,
    twin2d_routing_engine,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.point_catalog import (
    StaticPointCatalog,
)
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
)
from unit.dashboard_sqlite import dashboard_sqlite_session

SOURCE_ID = "0198f0c0-2222-7222-8222-222222222222"  # 测试数据源标识


class _NoopSessionSource:
    """拒绝真实建连的占位会话源，用于验证预扫描跳过独立查询。"""

    def __init__(self, known: set[str]) -> None:
        """初始化模拟已知点位集合与开启计数。Args: known。"""
        self.known = known
        self.session_open_count = 0

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        """在被意外打开会话时立即抛出断言错误。"""
        self.session_open_count += 1
        raise AssertionError("预扫描阶段不应额外打开 DatabasePointCatalog 会话")


def _boiler_scene(count: int = 4) -> dict[str, Any]:
    """构造含多台锅炉与压力/流量槽位的 2D 孪生配置。Args: count。"""
    return {
        "version": 1,
        "styles": [
            {
                "id": "boiler_style",
                "name": "锅炉",
                "size": {"w": 160, "h": 110},
                "slots": [
                    {"key": "pressure", "label": "压力", "unit": "MPa"},
                    {"key": "flow", "label": "流量", "unit": "t/h"},
                ],
                "prims": [
                    {
                        "id": "p_value",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "pressure"},
                    },
                    {
                        "id": "p_flow",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "flow"},
                    },
                ],
            }
        ],
        "nodes": [
            {
                "id": f"boiler_{index}",
                "name": f"{index}号锅炉",
                "styleId": "boiler_style",
                "x": 100 + index * 200,
                "y": 100,
            }
            for index in range(1, count + 1)
        ],
        "edges": [],
    }


def _piping_scene() -> dict[str, Any]:
    """构造用于 2D 管道布线性能与语义校验的工艺场景。"""
    return {
        "version": 1,
        "canvas": {"width": 1600, "height": 900},
        "styles": [
            {
                "id": "equip",
                "name": "设备",
                "size": {"w": 120, "h": 100},
                "ports": [
                    {
                        "id": "left",
                        "side": "left",
                        "at": {"kind": "rel", "x": 0.0, "y": 0.5},
                    },
                    {
                        "id": "right",
                        "side": "right",
                        "at": {"kind": "rel", "x": 1.0, "y": 0.5},
                    },
                ],
                "prims": [],
            }
        ],
        "nodes": [
            {
                "id": "boiler_1",
                "label": "1#锅炉",
                "styleId": "equip",
                "x": 100,
                "y": 300,
            },
            {
                "id": "obstacle_tank",
                "label": "阻挡罐",
                "styleId": "equip",
                "x": 400,
                "y": 280,
                "w": 160,
                "h": 140,
            },
            {
                "id": "header_1",
                "label": "分汽缸",
                "styleId": "equip",
                "x": 760,
                "y": 300,
            },
        ],
        "edges": [],
    }


async def _seed_dashboard_with_node(
    session: Any, *, config_json: dict[str, Any]
) -> tuple[Dashboard, DashboardNode]:
    """在内存 SQLite 中种入带单个 2D 孪生节点的大屏。

    Args: session, config_json。
    """
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(), name="测试项目", created_at=now, updated_at=now
    )
    dashboard = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="测试大屏",
        row_version=2,
        design_width=1920,
        design_height=1080,
        created_at=now,
        updated_at=now,
    )
    node = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        client_key="main-node",
        module_type="twin-2d-view",
        x_px=20,
        y_px=20,
        width_px=1600,
        height_px=900,
        z_index=1,
        config_json=config_json,
        created_at=now,
        updated_at=now,
    )
    session.add(project)
    await session.flush()
    session.add(dashboard)
    await session.flush()
    session.add(node)
    await session.flush()
    return dashboard, node


def _point_specs_for(keys: set[str]) -> dict[str, PointSpec]:
    """为点位键集合生成浮点类型元数据映射。Args: keys。"""
    return {
        key: PointSpec(
            node_key=key,
            source_id=uuid.UUID(SOURCE_ID),
            code=key.split(":")[1],
            name=key,
            data_type="float",
            unit="MPa",
            archive_enabled=True,
        )
        for key in keys
    }


async def test_f137_single_pass_resolution_and_cached_entity_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证批量绑点按节点缓存行表、单遍解析匹配且数据库目录合并单次查询。

    Args: monkeypatch。
    """
    keys = {
        f"{SOURCE_ID}:b{boiler_index}_{slot}"
        for boiler_index in range(1, 5)
        for slot in ("pressure", "flow")
    }
    read_specs_mock = AsyncMock(return_value=_point_specs_for(keys))
    monkeypatch.setattr(
        batch_binding_service, "read_point_specs", read_specs_mock
    )

    counts = {"rows": 0, "resolve": 0, "match": 0}
    orig_rows = batch_binding_planner.entity_rows_for_node
    orig_resolve = batch_binding_planner.resolve_target_field_key
    orig_match = batch_binding_planner.match_candidate

    def _spy_rows(node: DashboardNode) -> list[Any]:
        """统计 entity_rows_for_node 调用次数。Args: node。"""
        counts["rows"] += 1
        return orig_rows(node)

    def _spy_resolve(
        node: DashboardNode,
        item: BatchBindingTargetIn,
        *,
        entity_rows: Any = None,
    ) -> tuple[str | None, str | None, str | None]:
        """统计 resolve_target_field_key 调用次数。

        Args: node, item, entity_rows。
        """
        counts["resolve"] += 1
        return orig_resolve(node, item, entity_rows=entity_rows)

    def _spy_match(
        item: BatchBindingTargetIn,
        candidates: Any,
        entity_id: str | None,
        entity_slot: str | None,
    ) -> batch_binding_planner.MatchOutcome:
        """统计 match_candidate 调用次数。

        Args: item, candidates, entity_id, entity_slot。
        """
        counts["match"] += 1
        return orig_match(item, candidates, entity_id, entity_slot)

    for target_mod in (batch_binding_service, batch_binding_planner):
        monkeypatch.setattr(target_mod, "entity_rows_for_node", _spy_rows)
        monkeypatch.setattr(
            target_mod, "resolve_target_field_key", _spy_resolve
        )
        monkeypatch.setattr(target_mod, "match_candidate", _spy_match)

    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_dashboard_with_node(
            session, config_json={"twin2d": _boiler_scene(4)}
        )
        candidates = [
            BindingCandidateIn(
                node_key=f"{SOURCE_ID}:b{boiler_index}_{slot}",
                entity_id=f"boiler_{boiler_index}",
                entity_slot=slot,
                data_type="float",
            )
            for boiler_index in range(1, 5)
            for slot in ("pressure", "flow")
        ]
        items = [
            BatchBindingTargetIn(
                node_id=node.id,
                entity_id=f"boiler_{boiler_index}",
                entity_slot=slot,
                source_kind="opcua",
            )
            for boiler_index in range(1, 5)
            for slot in ("pressure", "flow")
        ]
        db_catalog = DatabasePointCatalog(sessions=_NoopSessionSource(keys))
        context = ValidationContext(
            catalog=load_module_catalog(), points=db_catalog
        )
        plan = await batch_binding_service.plan_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=BatchBindingPlanIn(items=items, candidates=candidates),
            context=context,
        )
        assert plan.is_applicable is True
        assert plan.ready_count == 8
        assert counts == {"rows": 1, "resolve": 8, "match": 8}
        assert read_specs_mock.await_count == 1


async def test_f137_static_catalog_independent_and_empty_or_sql_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证静态目录兼容独立查询、空候选零查库与元数据查询降级。

    Args: monkeypatch。
    """
    point_key = f"{SOURCE_ID}:b1_pressure"
    known_calls: list[frozenset[str]] = []

    class _TrackingStaticCatalog(StaticPointCatalog):
        """记录 known_node_keys 调用记录的静态点位目录。"""

        async def known_node_keys(
            self, node_keys: frozenset[str]
        ) -> frozenset[str]:
            """记录查询入参并委托静态目录求交集。Args: node_keys。"""
            known_calls.append(node_keys)
            return await super().known_node_keys(node_keys)

    read_specs_err = AsyncMock(
        side_effect=OperationalError("select", {}, Exception("no table"))
    )
    monkeypatch.setattr(
        batch_binding_service, "read_point_specs", read_specs_err
    )

    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_dashboard_with_node(
            session, config_json={"twin2d": _boiler_scene(1)}
        )
        context = ValidationContext(
            catalog=load_module_catalog(),
            points=_TrackingStaticCatalog(known_keys=frozenset({point_key})),
        )
        static_only = await batch_binding_service.plan_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=BatchBindingPlanIn(
                items=[
                    BatchBindingTargetIn(
                        node_id=node.id,
                        field_key="nodeValues[0].value",
                        source_kind="static",
                        static_value_json=1,
                    )
                ]
            ),
            context=context,
        )
        assert static_only.ready_count == 1
        assert known_calls == []
        assert read_specs_err.await_count == 0

        opcua_plan = await batch_binding_service.plan_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=BatchBindingPlanIn(
                items=[
                    BatchBindingTargetIn(
                        node_id=node.id,
                        entity_id="boiler_1",
                        entity_slot="pressure",
                        source_kind="opcua",
                        node_key=point_key,
                    )
                ]
            ),
            context=context,
        )
        assert opcua_plan.ready_count == 1
        assert known_calls == [frozenset({point_key})]
        assert read_specs_err.await_count == 1


async def test_f137_apply_preserves_post_lock_toctou_point_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证提交批量绑点仍在锁后复查点位存在性，防止并发删点位产生悬空绑定。

    Args: monkeypatch。
    """
    point_key = f"{SOURCE_ID}:b1_pressure"
    monkeypatch.setattr(
        batch_binding_service,
        "read_point_specs",
        AsyncMock(return_value=_point_specs_for({point_key})),
    )
    events: list[str] = []

    class _ConcurrentDeleteCatalog(DatabasePointCatalog):
        """模拟加锁后目标点位已被并发删除的数据库点位目录。"""

        async def known_node_keys(
            self, node_keys: frozenset[str]
        ) -> frozenset[str]:
            """记录锁后复查并返回空集合模拟点位已删除。Args: node_keys。"""
            events.append(f"known:{sorted(node_keys)}")
            return frozenset()

    async def _record_lock(_session: AsyncSession, keys: Any) -> None:
        """记录点位引用加锁调用顺序。Args: _session, keys。"""
        events.append(f"lock:{list(keys)}")

    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_dashboard_with_node(
            session, config_json={"twin2d": _boiler_scene(1)}
        )
        context = ValidationContext(
            catalog=load_module_catalog(),
            points=_ConcurrentDeleteCatalog(sessions=_NoopSessionSource(set())),
            lock_point_references=_record_lock,
        )
        with pytest.raises(BindingSourceInvalid):
            await batch_binding_service.apply_batch_bindings(
                session,
                dashboard_id=dashboard.id,
                payload=BatchBindingApplyIn(
                    expected_version=2,
                    items=[
                        BatchBindingTargetIn(
                            node_id=node.id,
                            entity_id="boiler_1",
                            entity_slot="pressure",
                            source_kind="opcua",
                            node_key=point_key,
                        )
                    ],
                ),
                context=context,
                caller_id=uuid7(),
            )
        assert events == [f"lock:['{point_key}']", f"known:['{point_key}']"]


def test_f137_evaluate_binding_item_fallback_without_pre_resolved() -> None:
    """验证直接调用 evaluate_binding_item 且不传预解析结果时仍完整工作。"""
    node_id = uuid7()
    point_key = f"{SOURCE_ID}:b1_pressure"
    node = DashboardNode(
        id=node_id,
        dashboard_id=uuid7(),
        module_type="twin-2d-view",
        x_px=0,
        y_px=0,
        width_px=800,
        height_px=600,
        z_index=0,
        config_json={"twin2d": _boiler_scene(1)},
    )
    item = BatchBindingTargetIn(
        node_id=node_id,
        entity_id="boiler_1",
        entity_slot="pressure",
        source_kind="opcua",
        node_key=point_key,
    )
    plan_context = batch_binding_planner.PlanContext(
        nodes_by_id={node_id: node},
        existing_by_slot={},
        duplicate_slots=frozenset(),
        candidates=[],
        point_specs=_point_specs_for({point_key}),
        known_points=frozenset({point_key}),
        dataset_columns={},
        should_overwrite=False,
        should_skip_existing=False,
    )
    resolved = batch_binding_planner.evaluate_binding_item(
        0, item, plan_context
    )
    assert resolved.row.status == "unique_match"
    assert resolved.field_key == "nodeValues[0].value"


async def test_f138_create_builds_bounds_once_reuses_endpoints_and_routes_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建管道仅构包围盒一次、解析端口一次并仅执行一轮 Dijkstra。

    Args: monkeypatch。
    """
    counts = {"bounds": 0, "port": 0, "route": 0}
    orig_bounds = twin2d_routing_engine.node_bounds_map
    orig_port = twin2d_routing_engine.resolve_port_endpoint
    orig_route = twin2d_routing_engine.route_orthogonal_pipe

    def _spy_bounds(scene: Any, *, styles_by_id: Any = None) -> Any:
        """统计 node_bounds_map 调用次数。Args: scene, styles_by_id。"""
        counts["bounds"] += 1
        return orig_bounds(scene, styles_by_id=styles_by_id)

    def _spy_port(*args: Any, **kwargs: Any) -> Any:
        """统计 resolve_port_endpoint 调用次数。Args: args, kwargs。"""
        counts["port"] += 1
        return orig_port(*args, **kwargs)

    def _spy_route(*args: Any, **kwargs: Any) -> Any:
        """统计 route_orthogonal_pipe 调用次数。Args: args, kwargs。"""
        counts["route"] += 1
        return orig_route(*args, **kwargs)

    monkeypatch.setattr(twin2d_routing_engine, "node_bounds_map", _spy_bounds)
    monkeypatch.setattr(twin2d_pipe_service, "resolve_port_endpoint", _spy_port)
    monkeypatch.setattr(
        twin2d_pipe_service, "route_orthogonal_pipe", _spy_route
    )

    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_dashboard_with_node(
            session, config_json={"twin2d": _piping_scene()}
        )
        result = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="create",
                edge_id="pipe_1",
                from_entity_id="boiler_1",
                from_port_id="right",
                to_entity_id="header_1",
                to_port_id="left",
                expected_version=2,
            ),
            caller_id=uuid7(),
        )
        assert result.issues == []
        assert result.route_diffs[0].is_routable is True
        assert counts == {"bounds": 1, "port": 2, "route": 1}


async def test_f138_unroutable_distinguishes_unpinned_vs_pinned_wording(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证无固定点失败仅寻路一次，带固定点失败复查无固定点以区分中文提示语。

    Args: monkeypatch。
    """
    route_calls = 0
    orig_route = twin2d_routing_engine.route_orthogonal_pipe

    def _spy_route(*args: Any, **kwargs: Any) -> tuple[list[Any], bool]:
        """统计 route_orthogonal_pipe 调用次数。Args: args, kwargs。"""
        nonlocal route_calls
        route_calls += 1
        return orig_route(*args, **kwargs)

    monkeypatch.setattr(
        twin2d_pipe_service, "route_orthogonal_pipe", _spy_route
    )

    async with dashboard_sqlite_session() as session:
        scene = _piping_scene()
        scene["edges"] = [
            {
                "id": "e1",
                "from": {"nodeId": "boiler_1", "portId": "right"},
                "to": {"nodeId": "header_1", "portId": "left"},
                "waypoints": [],
            }
        ]
        dashboard, node = await _seed_dashboard_with_node(
            session, config_json={"twin2d": scene}
        )

        pinned_blocked = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="reroute",
                edge_ids=["e1"],
                pinned_waypoints=[
                    Twin2dWaypointIn(x=480.0, y=350.0, pinned=True)
                ],
                dry_run=True,
            ),
            caller_id=uuid7(),
        )
        assert route_calls == 2
        assert [
            item.message
            for item in pinned_blocked.issues
            if item.code == "unroutable"
        ] == ["包含固定途经点时找不到无碰撞正交路径"]

        route_calls = 0
        node.config_json["twin2d"]["nodes"].append(
            {
                "id": "blocker_wall",
                "label": "封堵墙",
                "styleId": "equip",
                "x": 215,
                "y": 290,
                "w": 60,
                "h": 120,
            }
        )
        await session.flush()

        unpinned_blocked = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id, action="reroute", edge_ids=["e1"], dry_run=True
            ),
            caller_id=uuid7(),
        )
        assert route_calls == 1
        assert [
            item.message
            for item in unpinned_blocked.issues
            if item.code == "unroutable"
        ] == ["当前避障留白下找不到可用正交绕行路径"]

        route_calls = 0
        pinned_and_blocked = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="reroute",
                edge_ids=["e1"],
                pinned_waypoints=[
                    Twin2dWaypointIn(x=480.0, y=200.0, pinned=True)
                ],
                dry_run=True,
            ),
            caller_id=uuid7(),
        )
        assert route_calls == 2
        assert [
            item.message
            for item in pinned_and_blocked.issues
            if item.code == "unroutable"
        ] == ["当前避障留白下找不到可用正交绕行路径"]

        route_calls = 0
        manual_blocked = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="update",
                edge_id="e1",
                auto_route=False,
                dry_run=True,
            ),
            caller_id=uuid7(),
        )
        assert route_calls == 1
        assert [
            item.message
            for item in manual_blocked.issues
            if item.code == "unroutable"
        ] == ["当前避障留白下找不到可用正交绕行路径"]


async def test_f138_direct_engine_compat_and_dangling_reroute() -> None:
    """验证路由引擎独立调用兼容以及重布线悬空端点返回不可达差异。"""
    scene = _piping_scene()
    boxes = twin2d_routing_engine.node_bounds_map(scene)
    endpoint, error = twin2d_routing_engine.resolve_port_endpoint(
        scene, boxes, "boiler_1", "right"
    )
    assert error is None
    assert endpoint is not None
    assert endpoint.entity_id == "boiler_1"
    missing_ep, missing_err = twin2d_routing_engine.resolve_port_endpoint(
        scene, boxes, "ghost", "right"
    )
    assert missing_ep is None
    assert missing_err == "dangling_node"

    async with dashboard_sqlite_session() as session:
        scene["edges"] = [
            {
                "id": "e_bad",
                "from": {"nodeId": "ghost", "portId": "right"},
                "to": {"nodeId": "header_1", "portId": "left"},
                "waypoints": [],
            }
        ]
        dashboard, node = await _seed_dashboard_with_node(
            session, config_json={"twin2d": scene}
        )
        result = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id, action="reroute", dry_run=True
            ),
            caller_id=uuid7(),
        )
        assert result.route_diffs[0].is_routable is False
        assert [issue.code for issue in result.issues] == ["dangling_node"]

"""验证 2D 端口管道连接、全障碍正交避障布线、固定点保留与诊断（DT-10）。"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from lib.errors import ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dPipeIn,
    Twin2dWaypointIn,
)
from platform_server.apps.dashboard.services import twin2d_pipe_service
from platform_server.apps.dashboard.services.state import load_state
from unit.dashboard_sqlite import dashboard_sqlite_session

SOURCE_ID = "0198f0c0-4444-7444-8444-444444444444"  # 模拟点位源标识


def _piping_scene() -> dict[str, Any]:
    """构造左右两台连接设备与中间一台阻挡设备的 2D 工艺场景。"""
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
                "label": "中间阻挡罐",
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


async def _seed_pipe_dashboard(
    session: Any,
) -> tuple[Dashboard, DashboardNode]:
    """在内存 SQLite 种入 2D 管道测试大屏。Args: session。"""
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(), name="管道项目", created_at=now, updated_at=now
    )
    dashboard = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="管道工艺屏",
        row_version=2,
        design_width=1920,
        design_height=1080,
        created_at=now,
        updated_at=now,
    )
    node = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        module_type="twin-2d-view",
        x_px=20,
        y_px=20,
        width_px=1600,
        height_px=900,
        z_index=1,
        config_json={"twin2d": _piping_scene()},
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


async def test_create_obstacle_avoiding_pipe_and_reroute_after_move() -> None:
    """验证端口建管自动绕障、移动设备后预览差异并保留端口/流向/绑定/固定途经点。"""
    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_pipe_dashboard(session)

        created = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="create",
                edge_id="steam_main",
                from_entity_id="boiler_1",
                from_port_id="right",
                to_entity_id="header_1",
                to_port_id="left",
                pinned_waypoints=[
                    Twin2dWaypointIn(x=480.0, y=200.0, pinned=True)
                ],
                expected_version=2,
            ),
            caller_id=uuid7(),
        )
        assert created.saved_version == 3
        assert created.created_edge_id == "steam_main"
        assert created.issues == []
        assert created.route_diffs[0].is_routable is True
        assert created.route_diffs[0].preserved_pinned_count == 1

        session.add_all(
            [
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key="edgeValues[0].active",
                    source_kind="opcua",
                    node_key=f"{SOURCE_ID}:valve_open",
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key="edgeValues[0].direction",
                    source_kind="opcua",
                    node_key=f"{SOURCE_ID}:flow_dir",
                ),
            ]
        )
        await session.flush()

        node.config_json["twin2d"]["nodes"][0]["y"] = 460
        preview_reroute = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="reroute",
                moved_entity_ids=["boiler_1"],
                dry_run=True,
            ),
            caller_id=uuid7(),
        )
        assert preview_reroute.saved_version is None
        assert preview_reroute.route_diffs[0].is_changed is True
        assert preview_reroute.route_diffs[0].preserved_pinned_count == 1
        assert preview_reroute.issues == []

        committed = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="reroute",
                moved_entity_ids=["boiler_1"],
                expected_version=3,
            ),
            caller_id=uuid7(),
        )
        assert committed.saved_version == 4
        assert committed.issues == []
        edge = node.config_json["twin2d"]["edges"][0]
        assert edge["from"] == {"nodeId": "boiler_1", "portId": "right"}
        assert edge["to"] == {"nodeId": "header_1", "portId": "left"}
        assert any(pt.get("pinned") is True for pt in edge["waypoints"])

        state = await load_state(session, dashboard.id)
        keys = sorted(b.field_key for b in state.bindings_of(node.id))
        assert keys == ["edgeValues[0].active", "edgeValues[0].direction"]


async def test_pipe_inspect_detects_crossing_dangling_oob_and_unroutable() -> (
    None
):
    """验证诊断准确识别穿障设备、悬空节点/端口、越界途经点与无可用路径。"""
    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_pipe_dashboard(session)
        node.config_json["twin2d"]["edges"] = [
            {
                "id": "e_cross",
                "from": {"nodeId": "boiler_1", "portId": "right"},
                "to": {"nodeId": "header_1", "portId": "left"},
                "waypoints": [],
            },
            {
                "id": "e_dangling",
                "from": {"nodeId": "ghost_node", "portId": "right"},
                "to": {"nodeId": "header_1", "portId": "missing_port"},
                "waypoints": [],
            },
            {
                "id": "e_oob",
                "from": {"nodeId": "boiler_1", "portId": "right"},
                "to": {"nodeId": "header_1", "portId": "left"},
                "waypoints": [{"x": 2000, "y": -50}],
            },
        ]
        await session.flush()

        inspected = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(node_id=node.id, action="inspect"),
            caller_id=uuid7(),
        )
        codes_by_edge = {
            (issue.edge_id, issue.code): issue for issue in inspected.issues
        }
        assert ("e_cross", "obstacle_crossing") in codes_by_edge
        assert codes_by_edge[
            ("e_cross", "obstacle_crossing")
        ].obstacle_entity_ids == ["obstacle_tank"]
        assert ("e_dangling", "dangling_node") in codes_by_edge
        assert ("e_dangling", "dangling_port") in codes_by_edge
        assert ("e_oob", "waypoint_out_of_canvas") in codes_by_edge

        node.config_json["twin2d"]["nodes"].append(
            {
                "id": "blocker_wall",
                "label": "重叠封堵",
                "styleId": "equip",
                "x": 215,
                "y": 290,
                "w": 60,
                "h": 120,
            }
        )
        blocked = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="inspect",
                edge_ids=["e_cross"],
            ),
            caller_id=uuid7(),
        )
        assert any(issue.code == "unroutable" for issue in blocked.issues)


async def test_pipe_update_manual_waypoints_perim_ports_and_error_guards() -> (
    None
):
    """覆盖管道更新、手动途经点、周长端口计算、斜线穿障及非法入参校验。"""
    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_pipe_dashboard(session)
        node.config_json["twin2d"]["styles"][0]["ports"].extend(
            [
                {
                    "id": "top_p",
                    "side": "auto",
                    "at": {"kind": "perim", "t": 0.1},
                },
                {
                    "id": "bot_p",
                    "side": "auto",
                    "at": {"kind": "perim", "t": 0.6},
                },
            ]
        )
        await session.flush()

        created = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="create",
                edge_id="p_top_bot",
                from_entity_id="boiler_1",
                from_port_id="top_p",
                to_entity_id="header_1",
                to_port_id="bot_p",
                accent="#00ff88",
                label="蒸汽支管",
                expected_version=2,
            ),
            caller_id=uuid7(),
        )
        assert created.saved_version == 3

        updated = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(
                node_id=node.id,
                action="update",
                edge_id="p_top_bot",
                from_entity_id="boiler_1",
                from_port_id="right",
                to_entity_id="header_1",
                to_port_id="left",
                route="ortho",
                label="蒸汽主管",
                accent="#22ccff",
                auto_route=False,
                pinned_waypoints=[
                    Twin2dWaypointIn(x=480.0, y=120.0, pinned=True)
                ],
                expected_version=3,
            ),
            caller_id=uuid7(),
        )
        assert updated.saved_version == 4
        assert updated.route_diffs[0].preserved_pinned_count == 1

        for bad_pipe in (
            Twin2dPipeIn(
                node_id=node.id,
                action="create",
                edge_id="p_top_bot",
                from_entity_id="boiler_1",
                from_port_id="right",
                to_entity_id="header_1",
                to_port_id="left",
                dry_run=True,
            ),
            Twin2dPipeIn(
                node_id=node.id,
                action="create",
                from_entity_id="boiler_1",
                from_port_id="bad_port",
                to_entity_id="header_1",
                to_port_id="left",
                dry_run=True,
            ),
            Twin2dPipeIn(
                node_id=node.id,
                action="update",
                edge_id="missing_edge",
                dry_run=True,
            ),
            Twin2dPipeIn(node_id=uuid7(), action="inspect"),
        ):
            with pytest.raises(ValidationFailed):
                await twin2d_pipe_service.manage_twin2d_pipes(
                    session,
                    dashboard_id=dashboard.id,
                    payload=bad_pipe,
                    caller_id=uuid7(),
                )

"""验证大屏画布直接排版（对齐、分布、同尺寸、整理、层序与幂等，DT-07）。"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, cast

import pytest

from lib.errors import ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.errors import VersionConflict
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.authoring_ops import ArrangeNodesIn
from platform_server.apps.dashboard.services import arrange_service
from unit.dashboard_sqlite import dashboard_sqlite_session


async def _seed_layout_dashboard(
    session: Any,
) -> tuple[Dashboard, list[DashboardNode], DashboardNode, list[DashboardNode]]:
    """种入含顶层卡片与嵌套容器子节点的大屏。Args: session。"""
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(),
        name="排版项目",
        created_at=now,
        updated_at=now,
    )
    dashboard = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="排版测试屏",
        row_version=2,
        design_width=1920,
        design_height=1080,
        created_at=now,
        updated_at=now,
    )
    top_nodes = [
        DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            module_type="data-card",
            x_px=100,
            y_px=80,
            width_px=200,
            height_px=120,
            z_index=1,
            config_json={},
            created_at=now,
            updated_at=now,
        ),
        DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            module_type="data-card",
            x_px=420,
            y_px=150,
            width_px=240,
            height_px=140,
            z_index=2,
            config_json={},
            created_at=now,
            updated_at=now,
        ),
        DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            module_type="data-card",
            x_px=900,
            y_px=60,
            width_px=180,
            height_px=100,
            z_index=3,
            config_json={},
            created_at=now,
            updated_at=now,
        ),
    ]
    container = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        module_type="group-box",
        x_px=50,
        y_px=400,
        width_px=600,
        height_px=400,
        z_index=4,
        config_json={},
        created_at=now,
        updated_at=now,
    )
    children = [
        DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            parent_id=container.id,
            module_type="data-card",
            x_px=20,
            y_px=30,
            width_px=220,
            height_px=100,
            z_index=1,
            config_json={},
            created_at=now,
            updated_at=now,
        ),
        DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            parent_id=container.id,
            module_type="data-card",
            x_px=500,
            y_px=80,
            width_px=200,
            height_px=110,
            z_index=2,
            config_json={},
            created_at=now,
            updated_at=now,
        ),
    ]
    session.add(project)
    await session.flush()
    session.add(dashboard)
    await session.flush()
    session.add_all([*top_nodes, container])
    await session.flush()
    session.add_all(children)
    await session.flush()
    return dashboard, top_nodes, container, children


async def test_arrange_align_anchor_distribute_size_match_and_idempotency() -> (
    None
):
    """验证基准对齐、固定间距分布、同尺寸、排除项、层序调整与重复执行零偏移。"""
    async with dashboard_sqlite_session() as session:
        dashboard, top, _, _ = await _seed_layout_dashboard(session)
        ids = [node.id for node in top]

        aligned = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="align_top",
                node_ids=ids,
                anchor_node_id=top[1].id,
                expected_version=2,
            ),
            caller_id=uuid7(),
        )
        assert aligned.saved_version == 3
        assert aligned.changed_count == 2
        assert all(node.y_px == 150 for node in top)

        repeat = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="align_top",
                node_ids=ids,
                anchor_node_id=top[1].id,
                expected_version=3,
            ),
            caller_id=uuid7(),
        )
        assert repeat.changed_count == 0
        assert repeat.saved_version == 3

        sized = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="match_both",
                node_ids=ids,
                anchor_node_id=top[0].id,
                expected_version=3,
            ),
            caller_id=uuid7(),
        )
        assert sized.saved_version == 4
        assert all(
            node.width_px == 200 and node.height_px == 120 for node in top
        )

        spaced = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="distribute_x",
                node_ids=ids,
                gap=24,
                expected_version=4,
            ),
            caller_id=uuid7(),
        )
        assert spaced.saved_version == 5
        assert [node.x_px for node in top] == [100, 324, 548]

        spaced_again = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="distribute_x",
                node_ids=ids,
                gap=24,
                expected_version=5,
            ),
            caller_id=uuid7(),
        )
        assert spaced_again.changed_count == 0

        z_front = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="bring_to_front",
                node_ids=[top[0].id],
                expected_version=5,
            ),
            caller_id=uuid7(),
        )
        assert z_front.saved_version == 6
        assert top[0].z_index > top[2].z_index


async def test_arrange_nested_container_oob_tidy_and_mixed_parent() -> None:
    """验证嵌套容器边界、越界提示与钳位、排除项、自动整理以及跨层选择明确拒绝。"""
    async with dashboard_sqlite_session() as session:
        dashboard, top, container, children = await _seed_layout_dashboard(
            session
        )

        with pytest.raises(ValidationFailed) as exc_info:
            await arrange_service.arrange_nodes(
                session,
                dashboard_id=dashboard.id,
                payload=ArrangeNodesIn(
                    operation="align_left",
                    node_ids=[top[0].id, children[0].id],
                    dry_run=True,
                ),
                caller_id=uuid7(),
            )
        assert exc_info.value.details[0].code == "mixed_parent_selection"

        with pytest.raises(VersionConflict):
            await arrange_service.arrange_nodes(
                session,
                dashboard_id=dashboard.id,
                payload=ArrangeNodesIn(
                    operation="align_left",
                    node_ids=[top[0].id, top[1].id],
                    expected_version=99,
                ),
                caller_id=uuid7(),
            )

        dry_oob = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="align_top",
                node_ids=[children[0].id, children[1].id],
                dry_run=True,
            ),
            caller_id=uuid7(),
        )
        assert dry_oob.parent_id == container.id
        assert dry_oob.bounds_width == 600
        assert children[1].id in dry_oob.out_of_bounds_node_ids
        assert dry_oob.warnings

        clamped = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="align_top",
                node_ids=[children[0].id, children[1].id],
                clamp_to_bounds=True,
                expected_version=2,
            ),
            caller_id=uuid7(),
        )
        assert clamped.out_of_bounds_node_ids == []
        assert children[1].x_px == 400

        tidied = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="tidy",
                exclude_node_ids=[container.id],
                gap=16,
                dry_run=True,
            ),
            caller_id=uuid7(),
        )
        assert len(tidied.deltas) == 3
        assert all(delta.node_id != container.id for delta in tidied.deltas)


async def test_arrange_all_directions_zorder_and_guards() -> None:
    """覆盖六向对齐、无间距等距分布、四类层序与各类非法参数边界。"""
    async with dashboard_sqlite_session() as session:
        dashboard, top, container, _ = await _seed_layout_dashboard(session)
        ids = [node.id for node in top]

        for op in (
            "align_left",
            "align_right",
            "align_hcenter",
            "align_bottom",
            "align_vcenter",
            "distribute_x",
            "distribute_y",
            "match_width",
            "match_height",
            "send_to_back",
            "bring_forward",
            "send_backward",
        ):
            preview = await arrange_service.arrange_nodes(
                session,
                dashboard_id=dashboard.id,
                payload=ArrangeNodesIn(
                    operation=cast(Any, op),
                    node_ids=ids if op != "send_to_back" else [top[2].id],
                    dry_run=True,
                ),
                caller_id=uuid7(),
            )
            assert preview.is_dry_run is True

        spaced_y = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="distribute_y",
                node_ids=ids,
                anchor_node_id=top[0].id,
                gap=20,
                dry_run=True,
            ),
            caller_id=uuid7(),
        )
        assert len(spaced_y.deltas) == 3

        for bad_payload in (
            ArrangeNodesIn(
                operation="align_left", node_ids=[uuid7()], dry_run=True
            ),
            ArrangeNodesIn(
                operation="align_left",
                node_ids=[top[0].id],
                exclude_node_ids=[top[0].id],
                dry_run=True,
            ),
            ArrangeNodesIn(
                operation="align_left", node_ids=[top[0].id], dry_run=True
            ),
            ArrangeNodesIn(
                operation="distribute_x",
                node_ids=[top[0].id, top[1].id],
                dry_run=True,
            ),
            ArrangeNodesIn(
                operation="align_left",
                node_ids=ids,
                anchor_node_id=uuid7(),
                dry_run=True,
            ),
            ArrangeNodesIn(
                operation="align_left",
                node_ids=[top[0].id, top[1].id],
                anchor_node_id=top[2].id,
                dry_run=True,
            ),
            ArrangeNodesIn(
                operation="align_left",
                node_ids=ids,
                exclude_node_ids=[top[0].id],
                anchor_node_id=top[0].id,
                dry_run=True,
            ),
            ArrangeNodesIn(
                operation="align_left",
                node_ids=ids,
                parent_id=container.id,
                dry_run=True,
            ),
            ArrangeNodesIn(operation="tidy", parent_id=uuid7(), dry_run=True),
        ):
            with pytest.raises(ValidationFailed):
                await arrange_service.arrange_nodes(
                    session,
                    dashboard_id=dashboard.id,
                    payload=bad_payload,
                    caller_id=uuid7(),
                )

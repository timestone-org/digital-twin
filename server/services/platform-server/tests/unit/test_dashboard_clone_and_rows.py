"""验证节点样式复制、含绑定/子树克隆引用重定向与配置行安全增删（DT-08）。"""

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
from platform_server.apps.dashboard.schemas.authoring_ops import (
    CloneNodesIn,
    MutateConfigRowsIn,
)
from platform_server.apps.dashboard.services import (
    config_row_service,
    node_clone_service,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.state import load_state
from unit.dashboard_sqlite import dashboard_sqlite_session

SOURCE_ID = "0198f0c0-3333-7333-8333-333333333333"  # 模拟点位源标识


async def _seed_authoring_dashboard(
    session: Any,
) -> tuple[
    Dashboard, DashboardNode, DashboardNode, DashboardNode, DashboardNode
]:
    """种入容器、子卡片、外部目标卡片与 2D 工艺节点用于克隆与行增删测试。

    Args: session。
    """
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(), name="克隆测试", created_at=now, updated_at=now
    )
    container_id = uuid7()
    child_a_id = uuid7()
    child_b_id = uuid7()
    outside_id = uuid7()
    twin_id = uuid7()
    dashboard = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="创作测试屏",
        row_version=4,
        design_width=1920,
        design_height=1080,
        chrome_json={
            "interactions": [
                {
                    "id": "rule-internal",
                    "source": {"nodeId": str(child_a_id), "event": "click"},
                    "action": {"type": "toggle", "targets": [str(child_b_id)]},
                },
                {
                    "id": "rule-outgoing",
                    "source": {"nodeId": str(child_a_id), "event": "click"},
                    "action": {"type": "show", "targets": [str(outside_id)]},
                },
                {
                    "id": "rule-incoming",
                    "source": {"nodeId": str(outside_id), "event": "click"},
                    "action": {"type": "hide", "targets": [str(child_b_id)]},
                },
            ]
        },
        created_at=now,
        updated_at=now,
    )
    container = DashboardNode(
        id=container_id,
        dashboard_id=dashboard.id,
        client_key="panel_a",
        module_type="group-box",
        x_px=40,
        y_px=40,
        width_px=640,
        height_px=400,
        z_index=1,
        config_json={"title": "源分组"},
        created_at=now,
        updated_at=now,
    )
    child_a = DashboardNode(
        id=child_a_id,
        dashboard_id=dashboard.id,
        parent_id=container_id,
        client_key="card_a",
        module_type="data-card",
        x_px=10,
        y_px=10,
        width_px=280,
        height_px=160,
        z_index=1,
        config_json={
            "title": "源卡片",
            "__cardStyle": {"borderStyle": "glow", "bg": "#102030"},
            "cells": [
                {"label": "项0", "unit": "MPa"},
                {"label": "项1", "unit": "t/h"},
                {"label": "项2", "unit": "°C"},
            ],
        },
        created_at=now,
        updated_at=now,
    )
    child_b = DashboardNode(
        id=child_b_id,
        dashboard_id=dashboard.id,
        parent_id=container_id,
        client_key="card_b",
        module_type="data-card",
        x_px=310,
        y_px=10,
        width_px=280,
        height_px=160,
        z_index=2,
        config_json={
            "title": "目标卡片",
            "cells": [{"label": "保留标签", "unit": "kW"}],
        },
        created_at=now,
        updated_at=now,
    )
    outside = DashboardNode(
        id=outside_id,
        dashboard_id=dashboard.id,
        client_key="outside_card",
        module_type="data-card",
        x_px=800,
        y_px=40,
        width_px=280,
        height_px=160,
        z_index=2,
        config_json={"title": "外部卡"},
        created_at=now,
        updated_at=now,
    )
    twin_node = DashboardNode(
        id=twin_id,
        dashboard_id=dashboard.id,
        client_key="twin_node",
        module_type="twin-2d-view",
        x_px=40,
        y_px=480,
        width_px=1000,
        height_px=500,
        z_index=3,
        config_json={
            "twin2d": {
                "version": 1,
                "styles": [
                    {
                        "id": "boiler_st",
                        "name": "锅炉",
                        "size": {"w": 160, "h": 110},
                        "slots": [{"key": "p", "label": "压力"}],
                        "prims": [
                            {
                                "id": "p_txt",
                                "kind": "txt",
                                "src": {"kind": "slot", "slot": "p"},
                            }
                        ],
                    }
                ],
                "nodes": [
                    {
                        "id": "b1",
                        "label": "1号",
                        "styleId": "boiler_st",
                        "x": 100,
                        "y": 100,
                    },
                    {
                        "id": "b2",
                        "label": "2号",
                        "styleId": "boiler_st",
                        "x": 320,
                        "y": 100,
                    },
                ],
                "edges": [],
            }
        },
        created_at=now,
        updated_at=now,
    )
    session.add(project)
    await session.flush()
    session.add(dashboard)
    await session.flush()
    session.add_all([container, outside, twin_node])
    await session.flush()
    session.add_all([child_a, child_b])
    await session.flush()
    session.add_all(
        [
            DashboardBinding(
                id=uuid7(),
                node_id=child_a_id,
                field_key="cellValues[0].value",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:c0",
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=child_a_id,
                field_key="cellValues[2].value",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:c2",
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=twin_id,
                field_key="nodeValues[0].value",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:b1_p",
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=twin_id,
                field_key="nodeValues[1].value",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:b2_p",
            ),
        ]
    )
    await session.flush()
    return dashboard, container, child_a, child_b, twin_node


async def test_clone_style_only_and_subtree_with_interaction_redirection() -> (
    None
):
    """验证样式复制不改内容与绑定、子树克隆新 ID 不冲突且重定向内部联动。"""
    catalog = load_module_catalog()
    async with dashboard_sqlite_session() as session:
        dashboard, container, child_a, child_b, _ = (
            await _seed_authoring_dashboard(session)
        )

        style_res = await node_clone_service.clone_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=CloneNodesIn(
                mode="style_only",
                source_node_ids=[child_a.id],
                target_node_ids=[child_b.id],
                expected_version=4,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert style_res.saved_version == 5
        assert "__cardStyle" in style_res.copied_style_keys
        assert child_b.config_json["__cardStyle"]["borderStyle"] == "glow"
        assert child_b.config_json["title"] == "目标卡片"
        assert child_b.config_json["cells"][0]["label"] == "保留标签"

        cloned = await node_clone_service.clone_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=CloneNodesIn(
                mode="subtree",
                source_node_ids=[container.id],
                offset_x=40,
                offset_y=20,
                expected_version=5,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert cloned.saved_version == 6
        assert len(cloned.node_mappings) == 3
        assert cloned.cloned_interaction_count == 1
        assert {ref.direction for ref in cloned.external_references} == {
            "outgoing",
            "incoming",
        }

        state = await load_state(session, dashboard.id)
        mapping = {
            item.source_node_id: item.cloned_node_id
            for item in cloned.node_mappings
        }
        assert len(set(mapping.values()) & set(mapping.keys())) == 0
        cloned_child_a = next(
            node for node in state.nodes if node.id == mapping[child_a.id]
        )
        assert cloned_child_a.parent_id == mapping[container.id]
        assert len(state.bindings_of(cloned_child_a.id)) == 2
        assert child_a.x_px == 10
        assert container.x_px == 40
        interactions = dashboard.chrome_json["interactions"]
        assert len(interactions) == 4
        assert interactions[-1]["source"]["nodeId"] == str(mapping[child_a.id])
        assert interactions[-1]["action"]["targets"] == [
            str(mapping[child_b.id])
        ]


async def test_mutate_config_rows_warns_and_remaps_regular_and_twin2d() -> None:
    """验证配置行增删先提示绑定影响、确认后同步移除与重排常规及 2D 绑定。"""
    catalog = load_module_catalog()
    async with dashboard_sqlite_session() as session:
        dashboard, _, child_a, _, twin_node = await _seed_authoring_dashboard(
            session
        )

        added = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=child_a.id,
                field_key="cells",
                action="add",
                values={"label": "项3", "unit": "kPa"},
                expected_version=4,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert added.saved_version == 5
        assert added.row_count_after == 4

        with pytest.raises(ValidationFailed) as exc_info:
            await config_row_service.mutate_config_rows(
                session,
                dashboard_id=dashboard.id,
                payload=MutateConfigRowsIn(
                    node_id=child_a.id,
                    field_key="cells",
                    action="remove",
                    remove_index=0,
                    expected_version=5,
                ),
                catalog=catalog,
                caller_id=uuid7(),
            )
        assert (
            exc_info.value.details[0].code
            == "binding_impact_confirmation_required"
        )

        removed = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=child_a.id,
                field_key="cells",
                action="remove",
                remove_index=0,
                confirm_binding_impact=True,
                expected_version=5,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert removed.saved_version == 6
        assert {item.impact for item in removed.affected_bindings} == {
            "dropped",
            "reindexed",
        }
        state = await load_state(session, dashboard.id)
        remaining_keys = [b.field_key for b in state.bindings_of(child_a.id)]
        assert remaining_keys == ["cellValues[1].value"]

        twin_dry = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=twin_node.id,
                field_key="twin2d.nodes",
                action="remove",
                entity_id="b1",
                dry_run=True,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert twin_dry.is_requires_confirmation is True
        assert {item.impact for item in twin_dry.affected_bindings} == {
            "dropped",
            "reindexed",
        }

        twin_removed = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=twin_node.id,
                field_key="twin2d.nodes",
                action="remove",
                entity_id="b1",
                confirm_binding_impact=True,
                expected_version=6,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert twin_removed.saved_version == 7
        state_after = await load_state(session, dashboard.id)
        twin_bindings = state_after.bindings_of(twin_node.id)
        assert len(twin_bindings) == 1
        assert twin_bindings[0].field_key == "nodeValues[0].value"
        assert twin_bindings[0].node_key == f"{SOURCE_ID}:b2_p"


async def test_clone_interactions_bare_skip_and_config_row_edge_cases() -> None:
    """覆盖 setActive/openModal 联动重定向、无外壳跳过、插入顺延与越界报错。"""
    catalog = load_module_catalog()
    async with dashboard_sqlite_session() as session:
        dashboard, container, child_a, child_b, twin_node = (
            await _seed_authoring_dashboard(session)
        )
        dashboard.chrome_json["interactions"].extend(
            [
                {
                    "id": "rule-active",
                    "source": {"nodeId": str(child_a.id), "event": "click"},
                    "action": {
                        "type": "setActive",
                        "groups": [
                            {"value": "a", "targets": [str(child_b.id)]}
                        ],
                    },
                },
                {
                    "id": "rule-modal",
                    "source": {"nodeId": str(child_a.id), "event": "click"},
                    "action": {"type": "openModal", "target": str(child_b.id)},
                },
            ]
        )
        bare_node = DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            module_type="text-block",
            x_px=20,
            y_px=20,
            width_px=120,
            height_px=40,
            z_index=5,
            config_json={},
            created_at=datetime.now(UTC),
            updated_at=datetime.now(UTC),
        )
        session.add(bare_node)
        await session.flush()

        dry_clone = await node_clone_service.clone_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=CloneNodesIn(
                mode="with_bindings",
                source_node_ids=[child_a.id, child_b.id],
                target_parent_id=container.id,
                copy_bindings=False,
                dry_run=True,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert dry_clone.cloned_interaction_count == 3
        assert all(
            item.copied_binding_count == 0 for item in dry_clone.node_mappings
        )

        bare_style = await node_clone_service.clone_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=CloneNodesIn(
                mode="style_only",
                source_node_ids=[child_a.id],
                target_node_ids=[bare_node.id],
                dry_run=True,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert "__cardStyle" in bare_style.skipped_style_keys

        inserted = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=child_a.id,
                field_key="cells",
                action="add",
                insert_index=0,
                values={"label": "前置项"},
                expected_version=4,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert inserted.saved_version == 5
        assert len(inserted.affected_bindings) == 2

        for bad_row in (
            MutateConfigRowsIn(
                node_id=uuid7(),
                field_key="cells",
                action="add",
                dry_run=True,
            ),
            MutateConfigRowsIn(
                node_id=child_a.id,
                field_key="title",
                action="add",
                dry_run=True,
            ),
            MutateConfigRowsIn(
                node_id=child_a.id,
                field_key="twin2d.nodes",
                action="add",
                dry_run=True,
            ),
            MutateConfigRowsIn(
                node_id=child_a.id,
                field_key="cells",
                action="remove",
                remove_index=99,
                dry_run=True,
            ),
            MutateConfigRowsIn(
                node_id=twin_node.id,
                field_key="twin2d.nodes",
                action="remove",
                entity_id="unknown_entity",
                dry_run=True,
            ),
        ):
            with pytest.raises(ValidationFailed):
                await config_row_service.mutate_config_rows(
                    session,
                    dashboard_id=dashboard.id,
                    payload=bad_row,
                    catalog=catalog,
                    caller_id=uuid7(),
                )

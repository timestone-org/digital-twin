"""验证 R25b 过度防御清理（F-142）与各项必须保留的安全护栏契约。"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.collect.services.snapshot_source import PointReading
from platform_server.apps.collect.services.state_source import SourceRuntime
from platform_server.apps.dashboard.crud import dashboard_crud
from platform_server.apps.dashboard.crud import publish as publish_crud
from platform_server.apps.dashboard.errors import VersionConflict
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.authoring_ops import (
    ArrangeNodesIn,
    CloneNodesIn,
    MutateConfigRowsIn,
)
from platform_server.apps.dashboard.schemas.node_edits import Twin2dEditOp
from platform_server.apps.dashboard.schemas.snapshot import SnapshotCreateIn
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dAlignGroupIn,
    Twin2dAlignIn,
    Twin2dPipeIn,
    Twin2dStyleManageIn,
)
from platform_server.apps.dashboard.services import (
    arrange_service,
    config_row_service,
    live_runtime_service,
    node_clone_service,
    share_service,
    snapshot_service,
    twin2d_edits,
    twin2d_layout_service,
    twin2d_pipe_service,
    twin2d_style_service,
    twin2d_validators,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    require_expected_version,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from unit.dashboard_sqlite import dashboard_sqlite_session


def _sample_twin2d_scene() -> dict[str, Any]:
    """构造含样式、图元、变体、端口、设备与连线的最小 2D 场景文档。"""
    return {
        "version": 1,
        "canvas": {"width": 1200, "height": 800},
        "styles": [
            {
                "id": "boiler_s",
                "name": "锅炉样式",
                "size": {"w": 160, "h": 110},
                "ports": [
                    {"id": "out", "side": "right", "offset": 0.5},
                    {"id": "in", "side": "left", "offset": 0.5},
                ],
                "prims": [
                    {
                        "id": "p_label",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 10, "top": 12},
                        "size": {"w": 40, "h": 18},
                        "src": {"kind": "lit", "text": "压力"},
                    },
                    {
                        "id": "p_value",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 60, "top": 28},
                        "size": {"w": 48, "h": 18},
                        "src": {"kind": "lit", "text": "1.2"},
                    },
                ],
                "variants": [
                    {
                        "id": "v_alarm",
                        "when": {"kind": "status", "equals": "alarm"},
                        "rootPatch": {},
                        "patch": {},
                    }
                ],
            }
        ],
        "nodes": [
            {
                "id": "dev_a",
                "label": "一号锅炉",
                "styleId": "boiler_s",
                "x": 100,
                "y": 100,
            },
            {
                "id": "dev_b",
                "label": "二号锅炉",
                "styleId": "boiler_s",
                "x": 420,
                "y": 100,
            },
        ],
        "edges": [
            {
                "id": "edge_1",
                "styleId": "pipe_default",
                "route": "ortho",
                "from": {"nodeId": "dev_a", "portId": "out"},
                "to": {"nodeId": "dev_b", "portId": "in"},
                "waypoints": [],
            }
        ],
    }


async def _seed_ops_dashboard(
    session: AsyncSession,
) -> tuple[Dashboard, DashboardNode, DashboardNode]:
    """在内存 SQLite 中种入含 2D 节点与文本节点的测试大屏。Args: session。"""
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(), name="R25b测试项目", created_at=now, updated_at=now
    )
    dashboard = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="R25b测试大屏",
        row_version=3,
        design_width=1920,
        design_height=1080,
        created_at=now,
        updated_at=now,
    )
    twin_node = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        client_key="twin-main",
        module_type="twin-2d-view",
        x_px=20,
        y_px=20,
        width_px=1200,
        height_px=720,
        z_index=1,
        config_json={"twin2d": _sample_twin2d_scene()},
        created_at=now,
        updated_at=now,
    )
    peer_node = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        client_key="text-peer",
        module_type="text-block",
        x_px=1260,
        y_px=40,
        width_px=240,
        height_px=80,
        z_index=2,
        config_json={"text": "概览"},
        created_at=now,
        updated_at=now,
    )
    session.add(project)
    await session.flush()
    session.add(dashboard)
    await session.flush()
    session.add_all([twin_node, peer_node])
    await session.flush()
    return dashboard, twin_node, peer_node


def test_require_expected_version_enforces_presence_and_match() -> None:
    """验证 require_expected_version 对空值、版本冲突与匹配版本均正确处理。"""
    dashboard = Dashboard(
        id=uuid7(),
        project_id=uuid7(),
        name="版本测试屏",
        row_version=4,
    )
    with pytest.raises(ValidationFailed) as missing_error:
        require_expected_version(dashboard, None)
    assert missing_error.value.details[0].field == "expected_version"
    assert missing_error.value.details[0].code == "expected_version_required"

    with pytest.raises(VersionConflict):
        require_expected_version(dashboard, 3)

    require_expected_version(dashboard, 4)


async def test_six_ops_services_reject_none_expected_version_on_write() -> None:
    """验证 6 个写操作服务拒绝空期望版本且只读/预演路径不受影响。"""
    catalog = load_module_catalog()
    caller_id = uuid7()
    async with dashboard_sqlite_session() as session:
        dashboard, twin_node, peer_node = await _seed_ops_dashboard(session)

        bypassed_arrange = ArrangeNodesIn.model_construct(
            operation="align_left",
            node_ids=[twin_node.id, peer_node.id],
            exclude_node_ids=[],
            anchor_node_id=None,
            parent_id=None,
            gap=None,
            step_x=16,
            step_y=16,
            should_clamp_to_bounds=False,
            is_dry_run=False,
            expected_version=None,
        )
        with pytest.raises(ValidationFailed) as arrange_error:
            await arrange_service.arrange_nodes(
                session,
                dashboard_id=dashboard.id,
                payload=bypassed_arrange,
                caller_id=caller_id,
            )
        assert (
            arrange_error.value.details[0].code == "expected_version_required"
        )

        bypassed_clone = CloneNodesIn.model_construct(
            mode="with_bindings",
            source_node_ids=[peer_node.id],
            target_node_ids=[],
            target_parent_id=None,
            offset_x=16,
            offset_y=16,
            should_copy_bindings=True,
            is_dry_run=False,
            expected_version=None,
        )
        with pytest.raises(ValidationFailed) as clone_error:
            await node_clone_service.clone_nodes(
                session,
                dashboard_id=dashboard.id,
                payload=bypassed_clone,
                catalog=catalog,
                caller_id=caller_id,
            )
        assert clone_error.value.details[0].code == "expected_version_required"

        bypassed_row = MutateConfigRowsIn.model_construct(
            node_id=twin_node.id,
            field_key="twin2d.nodes",
            action="add",
            values={"id": "dev_c", "styleId": "boiler_s", "x": 600, "y": 100},
            insert_index=None,
            remove_index=None,
            entity_id=None,
            should_confirm_binding_impact=False,
            is_dry_run=False,
            expected_version=None,
        )
        with pytest.raises(ValidationFailed) as row_error:
            await config_row_service.mutate_config_rows(
                session,
                dashboard_id=dashboard.id,
                payload=bypassed_row,
                catalog=catalog,
                caller_id=caller_id,
            )
        assert row_error.value.details[0].code == "expected_version_required"

        align_group = Twin2dAlignGroupIn(
            group_id="g1", axis="top", prim_ids=["p_label", "p_value"]
        )
        bypassed_align = Twin2dAlignIn.model_construct(
            node_id=twin_node.id,
            scope="style",
            style_id="boiler_s",
            entity_id=None,
            groups=[align_group],
            sample_texts={},
            is_dry_run=False,
            expected_version=None,
        )
        with pytest.raises(ValidationFailed) as align_error:
            await twin2d_layout_service.align_twin2d_prims(
                session,
                dashboard_id=dashboard.id,
                payload=bypassed_align,
                caller_id=caller_id,
            )
        assert align_error.value.details[0].code == "expected_version_required"

        bypassed_style = Twin2dStyleManageIn.model_construct(
            node_id=twin_node.id,
            action="clone",
            source_style_id="boiler_s",
            new_style_id="boiler_s_copy",
            new_style_name="副本",
            assign_to_entity_ids=[],
            style_ids=[],
            styles=[],
            conflict_policy="error",
            is_dry_run=False,
            expected_version=None,
        )
        with pytest.raises(ValidationFailed) as style_error:
            await twin2d_style_service.manage_twin2d_styles(
                session,
                dashboard_id=dashboard.id,
                payload=bypassed_style,
                caller_id=caller_id,
            )
        assert style_error.value.details[0].code == "expected_version_required"

        bypassed_pipe = Twin2dPipeIn.model_construct(
            node_id=twin_node.id,
            action="reroute",
            edge_id=None,
            edge_ids=[],
            moved_entity_ids=[],
            from_entity_id=None,
            from_port_id=None,
            to_entity_id=None,
            to_port_id=None,
            style_id=None,
            route=None,
            accent=None,
            label=None,
            pinned_waypoints=None,
            clearance_px=12.0,
            should_auto_route=True,
            is_dry_run=False,
            expected_version=None,
        )
        with pytest.raises(ValidationFailed) as pipe_error:
            await twin2d_pipe_service.manage_twin2d_pipes(
                session,
                dashboard_id=dashboard.id,
                payload=bypassed_pipe,
                caller_id=caller_id,
            )
        assert pipe_error.value.details[0].code == "expected_version_required"

        dry_arrange = await arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard.id,
            payload=ArrangeNodesIn(
                operation="align_left",
                node_ids=[twin_node.id, peer_node.id],
                dry_run=True,
            ),
            caller_id=caller_id,
        )
        assert dry_arrange.is_dry_run is True

        exported_styles = await twin2d_style_service.manage_twin2d_styles(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dStyleManageIn(node_id=twin_node.id, action="export"),
            caller_id=caller_id,
        )
        assert exported_styles.action == "export"

        inspected_pipes = await twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dPipeIn(node_id=twin_node.id, action="inspect"),
            caller_id=caller_id,
        )
        assert inspected_pipes.action == "inspect"


def test_forbidden_keys_disjoint_from_all_twin2d_whitelists_and_rejected() -> (
    None
):
    """验证 FORBIDDEN_KEYS 与 6 组白名单严格不相交且保留键及未知键仍被拒绝。"""
    whitelists: dict[str, frozenset[str]] = {
        "prim": twin2d_validators._ALL_PRIM_PATCH_KEYS,
        "style": twin2d_edits._STYLE_KEYS,
        "variant": twin2d_edits._VARIANT_KEYS,
        "node": twin2d_edits._NODE_KEYS,
        "edge": twin2d_edits._EDGE_KEYS,
        "canvas": twin2d_edits._CANVAS_KEYS,
    }
    for name, allowed in whitelists.items():
        assert twin2d_validators.FORBIDDEN_KEYS.isdisjoint(
            allowed
        ), f"whitelist {name} overlaps FORBIDDEN_KEYS"

    rejected_ops = [
        Twin2dEditOp(
            target="style", style_id="boiler_s", patch={"__proto__": "x"}
        ),
        Twin2dEditOp(
            target="style", style_id="boiler_s", patch={"unknown_k": "x"}
        ),
        Twin2dEditOp(
            target="style_prim",
            style_id="boiler_s",
            prim_id="p_label",
            patch={"children": []},
        ),
        Twin2dEditOp(
            target="style_variant",
            style_id="boiler_s",
            variant_id="v_alarm",
            patch={"constructor": "bad"},
        ),
        Twin2dEditOp(target="node", node_id="dev_a", patch={"id": "hacked"}),
        Twin2dEditOp(
            target="edge", edge_id="edge_1", patch={"prototype": "bad"}
        ),
        Twin2dEditOp(target="canvas", patch={"kind": "bad"}),
    ]
    for op in rejected_ops:
        with pytest.raises(ValidationFailed) as error:
            twin2d_edits.apply_twin2d_ops(
                {"twin2d": _sample_twin2d_scene()}, [op], "twin-2d-view"
            )
        assert error.value.details[0].code == "invalid_edit"

    valid_ops = [
        Twin2dEditOp(target="style", style_id="boiler_s", patch={"name": "新"}),
        Twin2dEditOp(
            target="style_prim",
            style_id="boiler_s",
            prim_id="p_label",
            patch={"opacity": 0.8},
        ),
        Twin2dEditOp(
            target="style_variant",
            style_id="boiler_s",
            variant_id="v_alarm",
            patch={"rootPatch": {"scale": 1.05}},
        ),
        Twin2dEditOp(target="node", node_id="dev_a", patch={"label": "锅炉A"}),
        Twin2dEditOp(
            target="edge", edge_id="edge_1", patch={"label": "主管道"}
        ),
        Twin2dEditOp(target="canvas", patch={"showGrid": True}),
    ]
    config = {"twin2d": _sample_twin2d_scene()}
    delta, impacts = twin2d_edits.apply_twin2d_ops(
        config, valid_ops, "twin-2d-view"
    )
    assert len(delta) == len(valid_ops)
    assert len(impacts) == len(valid_ops)


@pytest.mark.parametrize(
    ("source_state", "is_current", "has_reading", "expected_refresh"),
    [
        ("online", True, True, "fresh"),
        ("online", False, True, "stale"),
        ("online", True, False, "waiting"),
        ("offline", True, True, "disconnected"),
        ("error", True, False, "disconnected"),
        ("disconnected", False, True, "disconnected"),
        ("stopped", True, False, "disconnected"),
        ("unknown", True, True, "disconnected"),
        ("", True, False, "disconnected"),
    ],
    ids=[
        "online_fresh",
        "online_stale",
        "online_waiting",
        "offline_with_reading",
        "error_no_reading",
        "disconnected_stale_reading",
        "stopped_no_reading",
        "unknown_with_reading",
        "empty_state_no_reading",
    ],
)
def test_live_runtime_is_disconnected_matches_not_is_online(
    source_state: str,
    is_current: bool,
    has_reading: bool,
    expected_refresh: str,
) -> None:
    """验证实时运行态断连判定严格等价于 not is_online 且已移除冗余状态集合。

    Args: source_state, is_current, has_reading, expected_refresh。
    """
    assert not hasattr(live_runtime_service, "_DISCONNECTED_STATES")
    node = DashboardNode(
        id=uuid7(),
        dashboard_id=uuid7(),
        module_type="kpi-card",
        x_px=0,
        y_px=0,
        width_px=200,
        height_px=120,
        z_index=1,
        config_json={},
    )
    binding = DashboardBinding(
        id=uuid7(),
        node_id=node.id,
        field_key="value",
        source_kind="opcua",
        node_key=f"{uuid.uuid4()}:temp",
    )
    reading = (
        PointReading(
            value=25.4,
            timestamp_ms=1_760_000_000_000,
            quality="good",
            is_current=is_current,
        )
        if has_reading
        else None
    )
    runtime = SourceRuntime(
        state=source_state,
        point_count=1,
        leader_instance=None,
        error_category=None,
        error_detail=None,
        updated_at=None,
    )
    outcome = live_runtime_service._build_opcua_outcome(
        node, binding, reading, runtime, has_recovered=False
    )
    assert outcome.is_disconnected is (source_state != "online")
    assert outcome.refresh_state == expected_refresh


async def test_snapshot_list_clamps_limit_and_paginates_has_more() -> None:
    """验证快照列表对非正 limit 保持夹紧防越界且精确计算游标与 has_more。"""
    async with dashboard_sqlite_session() as session:
        dashboard, _, _ = await _seed_ops_dashboard(session)
        empty_page = await snapshot_service.list_snapshots(
            session, dashboard_id=dashboard.id, limit=0
        )
        assert empty_page.items == []
        assert empty_page.has_more is False
        assert empty_page.next_cursor is None

        for label in ("快照1", "快照2", "快照3"):
            await snapshot_service.create_manual_snapshot(
                session,
                dashboard_id=dashboard.id,
                payload=SnapshotCreateIn(label=label),
                caller_id=uuid7(),
            )

        page_zero = await snapshot_service.list_snapshots(
            session, dashboard_id=dashboard.id, limit=0
        )
        assert len(page_zero.items) == 1
        assert page_zero.has_more is True
        assert page_zero.next_cursor == page_zero.items[-1].id

        page_neg = await snapshot_service.list_snapshots(
            session, dashboard_id=dashboard.id, limit=-5
        )
        assert len(page_neg.items) == 1
        assert page_neg.has_more is True
        assert page_neg.next_cursor == page_neg.items[-1].id

        page_tail = await snapshot_service.list_snapshots(
            session,
            dashboard_id=dashboard.id,
            limit=2,
            cursor=page_zero.next_cursor,
        )
        assert len(page_tail.items) == 2
        assert page_tail.has_more is False
        assert page_tail.next_cursor is None


async def test_public_dashboard_sql_queries_on_sqlite() -> None:
    """验证未公开目标、公开令牌字典与已公开大屏清单的简化 SQL 查询语义。"""
    async with dashboard_sqlite_session() as session:
        now = datetime.now(UTC)
        project = DashboardProject(
            id=uuid7(), name="公开查询项目", created_at=now, updated_at=now
        )
        session.add(project)
        await session.flush()

        pub_a = Dashboard(
            id=uuid7(),
            project_id=project.id,
            name="已发布A",
            is_public=True,
            public_token="tok-alpha",
            created_at=now,
            updated_at=now,
        )
        pub_b = Dashboard(
            id=uuid7(),
            project_id=project.id,
            name="已发布B",
            is_public=True,
            public_token="tok-beta",
            created_at=now,
            updated_at=now,
        )
        draft = Dashboard(
            id=uuid7(),
            project_id=project.id,
            name="草稿屏",
            is_public=False,
            public_token=None,
            created_at=now,
            updated_at=now,
        )
        session.add_all([pub_a, pub_b, draft])
        await session.flush()

        assert await dashboard_crud.unpublished_targets(session, set()) == []
        unpublished = await dashboard_crud.unpublished_targets(
            session, {pub_a.id, draft.id}
        )
        assert unpublished == [(draft.id, "草稿屏", "公开查询项目")]

        assert await share_service.public_tokens_of(session, set()) == {}
        tokens = await share_service.public_tokens_of(
            session, {pub_a.id, pub_b.id, draft.id}
        )
        assert tokens == {pub_a.id: "tok-alpha", pub_b.id: "tok-beta"}

        published = await publish_crud.published_dashboards(session)
        assert published == sorted(
            [(pub_a.id, "tok-alpha"), (pub_b.id, "tok-beta")],
            key=lambda item: item[0],
        )

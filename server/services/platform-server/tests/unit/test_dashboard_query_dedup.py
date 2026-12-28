"""验证大屏核心写读路径去重查询与匿名台账轻量投影契约。"""

from __future__ import annotations

import uuid
from copy import deepcopy
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.utils.ids import uuid7
from platform_server.apps.dashboard.crud import publish_crud
from platform_server.apps.dashboard.errors import NodeNotFound
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas import (
    DashboardCreateIn,
    DashboardUpdateIn,
    ProjectCreateIn,
)
from platform_server.apps.dashboard.schemas.node_edits import (
    EditBatch,
    NodeEdit,
)
from platform_server.apps.dashboard.schemas.p2_runtime import (
    InteractionStepIn,
    SnapshotCompareIn,
    VerifyInteractionsIn,
)
from platform_server.apps.dashboard.schemas.snapshot import (
    CandidateCheckIn,
    CandidateDashboardPatch,
    SnapshotCreateIn,
)
from platform_server.apps.dashboard.services import (
    dashboard_service,
    interaction_verify_service,
    node_edits,
    project_service,
    public_dataset,
    snapshot_compare_service,
    snapshot_service,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.state import DashboardState
from platform_server.apps.dataset.services import record_read
from unit.dashboard_sqlite import (
    CONTEXT,
    StatementLog,
    dashboard_sqlite_session,
    seed_binding,
    seed_dashboard,
    seed_node,
)


def _boiler_twin2d() -> dict[str, Any]:
    """构造含两台锅炉设备与引用槽图元的 2D 孪生场景配置。"""
    return {
        "version": 1,
        "canvas": {"width": 1200, "height": 720},
        "styles": [
            {
                "id": "boiler-style",
                "name": "锅炉",
                "size": {"w": 220, "h": 140},
                "slots": [
                    {"key": "pressure", "label": "压力", "kind": "live"},
                    {"key": "temp", "label": "温度", "kind": "live"},
                ],
                "prims": [
                    {
                        "id": "p_pressure",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "pressure"},
                        "at": {"kind": "abs", "left": 10, "top": 10},
                    },
                    {
                        "id": "p_temp",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "temp"},
                        "at": {"kind": "abs", "left": 10, "top": 40},
                    },
                ],
                "ports": [],
                "variants": [],
            }
        ],
        "edgeStyles": [],
        "nodes": [
            {
                "id": "b1",
                "styleId": "boiler-style",
                "label": "一号锅炉",
                "x": 100,
                "y": 100,
            },
            {
                "id": "b2",
                "styleId": "boiler-style",
                "label": "二号锅炉",
                "x": 400,
                "y": 100,
            },
        ],
        "edges": [],
    }


def _count_from(log: StatementLog, table_name: str) -> int:
    """统计已记录 SQL 中直接从指定表查询的次数。Args: log, table_name。"""
    marker = f"FROM platform.{table_name}"
    return sum(1 for sql in log.statements if marker in sql)


async def test_create_project_returns_zero_count_without_query() -> None:
    """验证创建新项目直接返回零大屏计数而不执行多余统计查询。"""
    async with dashboard_sqlite_session() as session:
        log = StatementLog()
        log.attach(session)
        created = await project_service.create_project(
            session, payload=ProjectCreateIn(name="新建空项目")
        )
        assert created.name == "新建空项目"
        assert created.dashboard_count == 0
        assert _count_from(log, "dashboards") == 0


async def test_create_dashboard_skips_empty_child_queries() -> None:
    """验证新建大屏直接返回空节点列表而不回查节点与绑定表。"""
    async with dashboard_sqlite_session() as session:
        project = DashboardProject(name="主项目")
        session.add(project)
        await session.flush()

        log = StatementLog()
        log.attach(session)
        created = await dashboard_service.create_dashboard(
            session,
            payload=DashboardCreateIn(project_id=project.id, name="空白大屏"),
        )
        assert created.name == "空白大屏"
        assert created.row_version == 1
        assert created.node_count == 0
        assert created.nodes == []
        assert _count_from(log, "dashboard_nodes") == 0
        assert _count_from(log, "dashboard_bindings") == 0


async def test_update_dashboard_reuses_loaded_state_without_reload() -> None:
    """验证更新大屏元数据复用已加载状态且出参与重新读取逐字段等价。"""
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        node = await seed_node(session, dashboard, client_key="n1")
        await seed_binding(session, node, index=0)

        log = StatementLog()
        log.attach(session)
        updated = await dashboard_service.update_dashboard(
            session,
            dashboard_id=dashboard.id,
            payload=DashboardUpdateIn(name="更新后大屏", expected_version=1),
        )
        assert updated.name == "更新后大屏"
        assert updated.row_version == 2
        assert updated.node_count == 1
        assert len(updated.nodes) == 1
        assert len(updated.nodes[0].bindings) == 1
        assert _count_from(log, "dashboard_nodes") == 1
        assert _count_from(log, "dashboard_bindings") == 1

        fresh = await dashboard_service.present_dashboard(session, dashboard)
        assert updated.model_dump(mode="json", by_alias=True) == (
            fresh.model_dump(mode="json", by_alias=True)
        )


async def test_apply_edits_reuses_pre_state_without_requerying_targets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证局部批量编辑复用已加载状态并保持重映射前快照与计数不受破坏。

    Args: monkeypatch。
    """
    catalog = load_module_catalog()
    dashboard_id = uuid7()
    node_id = uuid7()
    twin2d = _boiler_twin2d()
    swapped = deepcopy(twin2d)
    swapped["nodes"] = [swapped["nodes"][1], swapped["nodes"][0]]

    dashboard = Dashboard(
        id=dashboard_id,
        project_id=uuid7(),
        name="工艺屏",
        row_version=1,
        schema_version=1,
    )
    node = DashboardNode(
        id=node_id,
        dashboard_id=dashboard_id,
        parent_id=None,
        client_key="twin-main",
        module_type="twin-2d-view",
        x_px=0,
        y_px=0,
        width_px=1200,
        height_px=720,
        z_index=0,
        is_visible=True,
        config_json={"twin2d": twin2d},
    )
    bind_b1 = DashboardBinding(
        id=uuid7(),
        node_id=node_id,
        field_key="nodeValues[0].value",
        source_kind="opcua",
        node_key="src:b1_p",
    )
    bind_b2 = DashboardBinding(
        id=uuid7(),
        node_id=node_id,
        field_key="nodeValues[2].value",
        source_kind="opcua",
        node_key="src:b2_p",
    )
    pre_state = DashboardState(nodes=[node], bindings=[bind_b1, bind_b2])
    recorded_snapshots: list[dict[str, Any]] = []

    def _capture_snapshot(
        _session: AsyncSession,
        *,
        dashboard: Dashboard,
        state: DashboardState,
        source_action: str,
        created_by: uuid.UUID | None = None,
        document: dict[str, Any] | None = None,
    ) -> None:
        """记录快照调用入参供断言验证。

        Args: _session, dashboard, state, source_action, created_by, document。
        """
        recorded_snapshots.append(
            {
                "dashboard_id": dashboard.id,
                "node_count": len(state.nodes),
                "binding_count": len(state.bindings),
                "source_action": source_action,
                "created_by": created_by,
                "document": document,
            }
        )

    async def _forbid_query(*_args: object, **_kwargs: object) -> object:
        """禁止重复执行目标节点或绑定查询。Args: _args, _kwargs。"""
        raise AssertionError("不应在已有 pre_state 时重复查询数据库")

    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        node_edits, "locked_dashboard", AsyncMock(return_value=dashboard)
    )
    monkeypatch.setattr(
        node_edits, "find_receipt", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        node_edits, "load_state", AsyncMock(return_value=pre_state)
    )
    monkeypatch.setattr(node_edits, "edit_targets", _forbid_query)
    monkeypatch.setattr(node_edits.binding_crud, "list_by_nodes", _forbid_query)
    monkeypatch.setattr(node_edits, "record_snapshot", _capture_snapshot)

    identity = node_edits.EditIdentity(
        dashboard=dashboard_id, caller=uuid7(), command=uuid7()
    )
    batch = EditBatch(
        expected_version=1,
        edits=[NodeEdit(node_id=node_id, set_config={"twin2d": swapped})],
    )
    receipt = await node_edits.apply_edits(session, identity, batch, catalog)

    assert receipt.is_replay is False
    assert receipt.node_ids == [node_id]
    assert receipt.saved_version == 2
    assert bind_b1.field_key == "nodeValues[2].value"
    assert bind_b2.field_key == "nodeValues[0].value"
    assert len(pre_state.bindings) == 2
    assert len(recorded_snapshots) == 1
    assert recorded_snapshots[0]["node_count"] == 1
    assert recorded_snapshots[0]["binding_count"] == 2
    snap_doc = recorded_snapshots[0]["document"]
    assert snap_doc["nodes"][0]["bindings"][0]["field_key"] == (
        "nodeValues[0].value"
    )
    assert snap_doc["nodes"][0]["bindings"][1]["field_key"] == (
        "nodeValues[2].value"
    )


async def test_apply_edits_rejects_unknown_node_from_pre_state(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证复用预加载状态时若目标节点不在大屏内仍抛出未找到异常。

    Args: monkeypatch。
    """
    catalog = load_module_catalog()
    dashboard_id = uuid7()
    dashboard = Dashboard(
        id=dashboard_id,
        project_id=uuid7(),
        name="工艺屏",
        row_version=1,
        schema_version=1,
    )
    existing = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard_id,
        parent_id=None,
        client_key="only",
        module_type="action-button",
        x_px=0,
        y_px=0,
        width_px=120,
        height_px=40,
        z_index=0,
        is_visible=True,
        config_json={},
    )
    pre_state = DashboardState(nodes=[existing], bindings=[])

    async def _forbid_targets(*_args: object, **_kwargs: object) -> object:
        """禁止在已有 pre_state 时回查目标节点。Args: _args, _kwargs。"""
        raise AssertionError("不应回查 edit_targets")

    monkeypatch.setattr(
        node_edits, "locked_dashboard", AsyncMock(return_value=dashboard)
    )
    monkeypatch.setattr(
        node_edits, "find_receipt", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        node_edits, "load_state", AsyncMock(return_value=pre_state)
    )
    monkeypatch.setattr(node_edits, "edit_targets", _forbid_targets)

    identity = node_edits.EditIdentity(
        dashboard=dashboard_id, caller=uuid7(), command=uuid7()
    )
    batch = EditBatch(
        expected_version=1,
        edits=[NodeEdit(node_id=uuid7(), set_config={"disabled": True})],
    )
    with pytest.raises(NodeNotFound):
        await node_edits.apply_edits(
            AsyncMock(spec=AsyncSession), identity, batch, catalog
        )


async def test_verify_interactions_candidate_avoids_duplicate_load() -> None:
    """验证候选交互验证不重复查询大屏且完整保留候选与已保存联动覆盖语义。"""
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        button = await seed_node(
            session, dashboard, module_type="action-button", client_key="button"
        )
        pane = await seed_node(
            session, dashboard, module_type="data-card", client_key="pane"
        )
        pane.is_visible = False
        dashboard.chrome_json = {
            "interactions": [
                {
                    "id": "saved-show",
                    "source": {"nodeId": str(button.id), "event": "click"},
                    "action": {"type": "show", "targets": [str(pane.id)]},
                }
            ]
        }
        await session.flush()
        dashboard_id = dashboard.id
        button_id = button.id
        pane_id = pane.id
        session.expunge_all()

        log = StatementLog()
        log.attach(session)
        override_out = await interaction_verify_service.verify_interactions(
            session,
            dashboard_id=dashboard_id,
            payload=VerifyInteractionsIn(
                candidate=CandidateCheckIn(
                    expected_version=1,
                    dashboard=CandidateDashboardPatch(chrome_json={}),
                ),
                steps=[
                    InteractionStepIn(action="click_node", node_id=button_id)
                ],
            ),
            context=CONTEXT,
        )
        assert override_out.document_source == "candidate_in_memory"
        assert override_out.steps[0].status == "no_rule"
        assert _count_from(log, "dashboards") == 1
        assert _count_from(log, "dashboard_nodes") == 1
        assert _count_from(log, "dashboard_bindings") == 1

        fallback_out = await interaction_verify_service.verify_interactions(
            session,
            dashboard_id=dashboard_id,
            payload=VerifyInteractionsIn(
                candidate=CandidateCheckIn(expected_version=1),
                steps=[
                    InteractionStepIn(action="click_node", node_id=button_id)
                ],
            ),
            context=CONTEXT,
        )
        assert fallback_out.is_all_passed is True
        assert fallback_out.steps[0].matched_rule_ids == ["saved-show"]
        assert fallback_out.steps[0].visibility_changes[str(pane_id)] is True
        assert fallback_out.is_restored_to_initial is False


async def test_compare_snapshots_queries_once_and_reuses_same_target() -> None:
    """验证快照对比仅查一次大屏并在基线与目标相同时复用解析文档。"""
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        node = await seed_node(session, dashboard, client_key="n1")
        await seed_binding(session, node, index=0)
        snap = await snapshot_service.create_manual_snapshot(
            session,
            dashboard_id=dashboard.id,
            payload=SnapshotCreateIn(label="v1"),
            caller_id=uuid7(),
        )
        dashboard_id = dashboard.id
        snap_id = snap.id

        session.expunge_all()
        both_current_log = StatementLog()
        both_current_log.attach(session)
        both_current = await snapshot_compare_service.compare_snapshots(
            session,
            dashboard_id=dashboard_id,
            payload=SnapshotCompareIn(
                base_snapshot_id=None, target_snapshot_id=None
            ),
        )
        assert both_current.is_identical is True
        assert both_current.base_label == both_current.target_label
        assert _count_from(both_current_log, "dashboards") == 1
        assert _count_from(both_current_log, "dashboard_nodes") == 1

        session.expunge_all()
        same_snap_log = StatementLog()
        same_snap_log.attach(session)
        same_snap = await snapshot_compare_service.compare_snapshots(
            session,
            dashboard_id=dashboard_id,
            payload=SnapshotCompareIn(
                base_snapshot_id=snap_id, target_snapshot_id=snap_id
            ),
        )
        assert same_snap.is_identical is True
        assert _count_from(same_snap_log, "dashboards") == 1
        assert _count_from(same_snap_log, "dashboard_snapshots") == 1

        session.expunge_all()
        diff_log = StatementLog()
        diff_log.attach(session)
        compared = await snapshot_compare_service.compare_snapshots(
            session,
            dashboard_id=dashboard_id,
            payload=SnapshotCompareIn(
                base_snapshot_id=snap_id, target_snapshot_id=None
            ),
        )
        assert compared.is_identical is True
        assert _count_from(diff_log, "dashboards") == 1


async def test_dataset_keys_of_returns_sorted_deduplicated_keys() -> None:
    """验证台账键轻量投影查询仅提取当前大屏合法台账键并去重排序。"""
    async with dashboard_sqlite_session() as session:
        dash_a = await seed_dashboard(session)
        dash_b = await seed_dashboard(session)
        node_a = await seed_node(session, dash_a, client_key="a")
        node_b = await seed_node(session, dash_b, client_key="b")
        session.add_all(
            [
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_a.id,
                    field_key="anchorValues[0].value",
                    source_kind="dataset",
                    detail_json={"dataset_key": "ds:tbl_b:col2"},
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_a.id,
                    field_key="anchorValues[1].value",
                    source_kind="dataset",
                    detail_json={"dataset_key": "ds:tbl_b:col2"},
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_a.id,
                    field_key="anchorValues[2].value",
                    source_kind="dataset",
                    detail_json={"dataset_key": "ds:tbl_a:col1"},
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_a.id,
                    field_key="anchorValues[3].value",
                    source_kind="dataset",
                    detail_json={"dataset_key": ""},
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_a.id,
                    field_key="anchorValues[4].value",
                    source_kind="dataset",
                    detail_json={"dataset_key": 123},
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_a.id,
                    field_key="anchorValues[5].value",
                    source_kind="dataset",
                    detail_json=None,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_a.id,
                    field_key="anchorValues[6].value",
                    source_kind="opcua",
                    node_key="src:p1",
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node_b.id,
                    field_key="anchorValues[0].value",
                    source_kind="dataset",
                    detail_json={"dataset_key": "ds:other:col"},
                ),
            ]
        )
        await session.flush()

        log = StatementLog()
        log.attach(session)
        keys = await publish_crud.dataset_keys_of(session, dash_a.id)
        assert keys == ["ds:tbl_a:col1", "ds:tbl_b:col2"]
        assert len(log.statements) == 1
        assert "config_json" not in log.statements[0]


async def test_public_dataset_latest_uses_lightweight_projection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证匿名公开台账最新值接口走轻量投影且不加载整屏节点配置。

    Args: monkeypatch。
    """
    async with dashboard_sqlite_session() as session:
        dashboard = await seed_dashboard(session)
        dashboard.is_public = True
        dashboard.public_token = "pub-token-r24a"
        node = await seed_node(session, dashboard, client_key="card-1")
        node.config_json = {"heavy": "x" * 2048}
        session.add_all(
            [
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key="anchorValues[0].value",
                    source_kind="dataset",
                    detail_json={"dataset_key": "ds:kpi:power"},
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=node.id,
                    field_key="anchorValues[1].value",
                    source_kind="dataset",
                    detail_json={"dataset_key": "invalid-key"},
                ),
            ]
        )
        await session.flush()

        ts = datetime(2026, 8, 14, 12, 0, 0, tzinfo=UTC)
        latest = record_read.LatestByCode(
            table_id=uuid7(),
            collect_mode="manual",
            collect_interval_ms=60_000,
            is_enabled=True,
            column_keys=frozenset({"power"}),
            ts=ts,
            values={"power": "128.5"},
        )
        monkeypatch.setattr(
            record_read, "read_latest_by_code", AsyncMock(return_value=latest)
        )

        log = StatementLog()
        log.attach(session)
        out = await public_dataset.read_public_dataset_latest(
            session, public_token="pub-token-r24a"
        )
        assert [item.dataset_key for item in out.items] == [
            "ds:kpi:power",
            "invalid-key",
        ]
        assert out.items[0].status == "ok"
        assert out.items[0].value == "128.5"
        assert out.items[1].status == "error"
        assert all("config_json" not in sql for sql in log.statements)

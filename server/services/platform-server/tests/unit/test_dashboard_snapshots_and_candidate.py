"""验证 DT-04 大屏快照留存、脱敏、游标分页、版本保护回滚与 MCP 目录契约。"""

from __future__ import annotations

import json
import uuid
from copy import deepcopy
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import NotFound, ValidationFailed
from platform_server.apps.dashboard.errors import VersionConflict
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardSnapshot,
)
from platform_server.apps.dashboard.schemas import DashboardUpdateIn
from platform_server.apps.dashboard.schemas.snapshot import (
    SnapshotCreateIn,
    SnapshotRestoreIn,
)
from platform_server.apps.dashboard.services import (
    StaticPointCatalog,
    ValidationContext,
    dashboard_service,
    snapshot_service,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    build_snapshot_document,
)
from platform_server.apps.mcp.catalog import Catalog
from unit.dashboard_sqlite import (
    CONTEXT,
    open_engine,
    seed_binding,
    seed_dashboard,
    seed_node,
)

_SCHEMA = Path(__file__).resolve().parents[2] / "openapi.json"  # 平台契约路径
_VALID_POINT_KEY = (  # 符合 {source_id}:{point_code} 契约的测试点位键
    "0198f0c0-0000-7000-8000-000000000001:b1_p"
)


def _sample_dashboard_and_state() -> tuple[Dashboard, DashboardState]:
    """构造带公开票据、主题、联动规则、2D 节点与绑定的测试大屏状态。"""
    now = datetime.now(UTC)
    dash_id = uuid.uuid4()
    twin_node_id = uuid.uuid4()
    modal_node_id = uuid.uuid4()
    target_dash_id = uuid.uuid4()
    dashboard = Dashboard(
        id=dash_id,
        project_id=uuid.uuid4(),
        name="蒸汽供应驾驶舱",
        description="原说明",
        design_width=1920,
        design_height=1080,
        theme_json={"mode": "dark", "tokens": {"primary": "#22d3ee"}},
        chrome_json={
            "interactions": [
                {
                    "source": {"nodeId": str(twin_node_id)},
                    "action": {
                        "type": "openModal",
                        "target": str(modal_node_id),
                    },
                },
                {
                    "source": {"nodeId": str(modal_node_id)},
                    "action": {
                        "type": "navigate",
                        "target": str(target_dash_id),
                    },
                },
            ]
        },
        row_version=5,
        schema_version=1,
        is_public=True,
        public_token="tok-do-not-rotate-or-leak",
        created_at=now,
        updated_at=now,
    )
    twin_node = DashboardNode(
        id=twin_node_id,
        dashboard_id=dash_id,
        parent_id=None,
        client_key="twin-main",
        module_type="twin-2d-view",
        x_px=0,
        y_px=0,
        width_px=1200,
        height_px=720,
        z_index=1,
        is_visible=True,
        config_json={
            "twin2d": {
                "styles": [
                    {
                        "id": "boiler",
                        "name": "锅炉",
                        "slots": [
                            {"key": "pressure", "label": "压力", "kind": "live"}
                        ],
                        "prims": [
                            {
                                "id": "p_lbl",
                                "kind": "txt",
                                "src": {"kind": "slot", "slot": "pressure"},
                                "at": {"kind": "abs", "left": 20, "top": 20},
                            }
                        ],
                        "variants": [],
                    }
                ],
                "nodes": [
                    {"id": "b1", "styleId": "boiler", "label": "1号锅炉"},
                    {"id": "b2", "styleId": "boiler", "label": "2号锅炉"},
                ],
                "edges": [],
            },
            "api_key": "secret-should-be-stripped",
        },
        created_at=now,
        updated_at=now,
    )
    modal_node = DashboardNode(
        id=modal_node_id,
        dashboard_id=dash_id,
        parent_id=None,
        client_key="info-modal",
        module_type="text-block",
        x_px=100,
        y_px=100,
        width_px=400,
        height_px=200,
        z_index=2,
        is_visible=True,
        config_json={"text": "测点说明"},
        created_at=now,
        updated_at=now,
    )
    bind_opcua = DashboardBinding(
        id=uuid.uuid4(),
        node_id=twin_node_id,
        field_key="nodeValues[0].value",
        source_kind="opcua",
        node_key=_VALID_POINT_KEY,
        created_at=now,
        updated_at=now,
    )
    bind_dataset = DashboardBinding(
        id=uuid.uuid4(),
        node_id=twin_node_id,
        field_key="nodeValues[1].value",
        source_kind="dataset",
        detail_json={"dataset_key": "ds:steam:p2"},
        created_at=now,
        updated_at=now,
    )
    return dashboard, DashboardState(
        nodes=[twin_node, modal_node],
        bindings=[bind_opcua, bind_dataset],
    )


def test_dt04_snapshot_document_excludes_public_token_and_credentials() -> None:
    """验证快照载荷完整保留主题令牌、联动与节点绑定且剔除公开票据与凭据。"""
    dashboard, state = _sample_dashboard_and_state()
    doc = build_snapshot_document(dashboard, state)
    assert "public_token" not in doc
    assert "is_public" not in doc
    assert doc["theme_json"] == {
        "mode": "dark",
        "tokens": {"primary": "#22d3ee"},
    }
    assert len(doc["chrome_json"]["interactions"]) == 2
    assert len(doc["nodes"]) == 2
    assert "api_key" not in doc["nodes"][0]["config_json"]
    assert len(doc["nodes"][0]["bindings"]) == 2


async def test_dt04_snapshot_list_get_create_and_restore_preserves_ticket(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证快照列表分页、创建、版本冲突阻断与恢复回读且不轮换公开票据。

    Args: monkeypatch。
    """
    dashboard, original_state = _sample_dashboard_and_state()
    original_token = dashboard.public_token
    original_doc = build_snapshot_document(dashboard, original_state)
    now = datetime.now(UTC)
    snap_id = uuid.uuid4()
    saved_snapshot = DashboardSnapshot(
        id=snap_id,
        dashboard_id=dashboard.id,
        row_version=5,
        schema_version=1,
        source_action="manual",
        label="修改前基线",
        created_by=uuid.uuid4(),
        node_count=2,
        binding_count=2,
        document_json=deepcopy(original_doc),
        created_at=now,
        updated_at=now,
    )

    dashboard.name = "误改后的名称"
    dashboard.design_width = 1280
    dashboard.theme_json = {"mode": "light"}
    dashboard.chrome_json = {"interactions": []}
    dashboard.row_version = 7

    session = AsyncMock(spec=AsyncSession)
    added_rows: list[object] = []
    session.add.side_effect = added_rows.append
    applied_plans: list[int] = []

    async def fake_apply_plan(
        _session: AsyncSession, *, dashboard: Dashboard, state: Any, plan: Any
    ) -> None:
        """记录恢复应用的节点计划规模。"""
        assert dashboard.id
        assert len(state.nodes) == 2
        applied_plans.append(len(plan.nodes))

    monkeypatch.setattr(
        snapshot_service,
        "require_dashboard",
        AsyncMock(return_value=dashboard),
    )
    monkeypatch.setattr(
        snapshot_service,
        "locked_dashboard",
        AsyncMock(return_value=dashboard),
    )
    monkeypatch.setattr(
        snapshot_service,
        "load_state",
        AsyncMock(return_value=original_state),
    )
    monkeypatch.setattr(
        snapshot_service,
        "apply_layout_plan",
        fake_apply_plan,
    )
    monkeypatch.setattr(
        snapshot_service,
        "present_dashboard",
        AsyncMock(
            side_effect=lambda _s, current: dashboard_service.to_dashboard_out(
                current,
                nodes=[
                    dashboard_service.to_node_out(
                        n, bindings=original_state.bindings_of(n.id)
                    )
                    for n in original_state.nodes
                ],
            )
        ),
    )
    monkeypatch.setattr(
        snapshot_service.snapshot_crud,
        "list_by_dashboard",
        AsyncMock(return_value=[saved_snapshot, saved_snapshot]),
    )
    monkeypatch.setattr(
        snapshot_service.snapshot_crud,
        "get",
        AsyncMock(return_value=saved_snapshot),
    )
    monkeypatch.setattr(
        snapshot_service.snapshot_crud,
        "prune_auto_snapshots",
        AsyncMock(return_value=None),
    )

    page = await snapshot_service.list_snapshots(
        session, dashboard_id=dashboard.id, limit=1
    )
    assert len(page.items) == 1
    assert page.has_more is True
    assert page.next_cursor == snap_id

    detail = await snapshot_service.get_snapshot(
        session, dashboard_id=dashboard.id, snapshot_id=snap_id
    )
    assert detail.document_json["name"] == "蒸汽供应驾驶舱"

    caller_id = uuid.uuid4()
    created = await snapshot_service.create_manual_snapshot(
        session,
        dashboard_id=dashboard.id,
        payload=SnapshotCreateIn(label="手工存档"),
        caller_id=caller_id,
    )
    assert created.source_action == "manual"
    assert created.label == "手工存档"

    context = ValidationContext(
        catalog=load_module_catalog(),
        points=StaticPointCatalog({_VALID_POINT_KEY}),
    )
    with pytest.raises(VersionConflict):
        await snapshot_service.restore_snapshot(
            session,
            dashboard_id=dashboard.id,
            snapshot_id=snap_id,
            payload=SnapshotRestoreIn(expected_version=6),
            context=context,
            caller_id=caller_id,
        )

    restored = await snapshot_service.restore_snapshot(
        session,
        dashboard_id=dashboard.id,
        snapshot_id=snap_id,
        payload=SnapshotRestoreIn(expected_version=7),
        context=context,
        caller_id=caller_id,
    )
    assert restored.saved_version == 8
    assert restored.restored_from_snapshot_id == snap_id
    assert restored.restored_from_version == 5
    assert dashboard.name == "蒸汽供应驾驶舱"
    assert dashboard.design_width == 1920
    assert dashboard.theme_json == {
        "mode": "dark",
        "tokens": {"primary": "#22d3ee"},
    }
    assert len(dashboard.chrome_json["interactions"]) == 2
    assert dashboard.is_public is True
    assert dashboard.public_token == original_token
    assert applied_plans == [2]
    assert any(
        isinstance(item, DashboardSnapshot)
        and item.source_action == "pre_restore"
        for item in added_rows
    )

    monkeypatch.setattr(
        snapshot_service.snapshot_crud, "get", AsyncMock(return_value=None)
    )
    with pytest.raises(NotFound):
        await snapshot_service.get_snapshot(
            session, dashboard_id=dashboard.id, snapshot_id=uuid.uuid4()
        )
    with pytest.raises(NotFound):
        await snapshot_service.restore_snapshot(
            session,
            dashboard_id=dashboard.id,
            snapshot_id=uuid.uuid4(),
            payload=SnapshotRestoreIn(expected_version=8),
            context=context,
            caller_id=caller_id,
        )


async def test_dt04_restore_rejects_corrupted_snapshot_document(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证缺少合法节点数组的损坏快照被拒绝而不修改当前大屏。

    Args: monkeypatch。
    """
    dashboard, state = _sample_dashboard_and_state()
    now = datetime.now(UTC)
    broken = DashboardSnapshot(
        id=uuid.uuid4(),
        dashboard_id=dashboard.id,
        row_version=2,
        schema_version=1,
        source_action="manual",
        node_count=0,
        binding_count=0,
        document_json={"nodes": "corrupted"},
        created_at=now,
        updated_at=now,
    )
    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        snapshot_service, "locked_dashboard", AsyncMock(return_value=dashboard)
    )
    monkeypatch.setattr(
        snapshot_service.snapshot_crud, "get", AsyncMock(return_value=broken)
    )
    monkeypatch.setattr(
        snapshot_service, "load_state", AsyncMock(return_value=state)
    )
    context = ValidationContext(
        catalog=load_module_catalog(), points=StaticPointCatalog()
    )
    with pytest.raises(ValidationFailed):
        await snapshot_service.restore_snapshot(
            session,
            dashboard_id=dashboard.id,
            snapshot_id=broken.id,
            payload=SnapshotRestoreIn(expected_version=5),
            context=context,
            caller_id=None,
        )


def test_dt04_mcp_catalog_exposes_candidate_check_and_snapshot_ops() -> None:
    """验证候选检查与快照恢复操作已正确登记到 MCP 读写目录。"""
    catalog = Catalog(json.loads(_SCHEMA.read_text(encoding="utf-8")))
    check_op = catalog.describe("design.check_candidate")
    assert check_op["tool"] == "platform_read"
    assert check_op["method"] == "POST"
    assert check_op["pathTemplate"].endswith(":check-candidate")

    list_op = catalog.describe("design.list_snapshots")
    assert list_op["tool"] == "platform_read"
    read_op = catalog.describe("design.read_snapshot")
    assert read_op["tool"] == "platform_read"

    create_op = catalog.describe("design.create_snapshot")
    assert create_op["tool"] == "platform_write"
    assert create_op["idempotencyKey"] == "required"

    restore_op = catalog.describe("design.restore_snapshot")
    assert restore_op["tool"] == "platform_write"
    assert restore_op["idempotencyKey"] == "required"


async def test_dt04_sqlite_roundtrip_modify_restore_and_readback() -> None:
    """在真实 SQLite 事务中验证修改自动留存快照、恢复与回读完全一致。"""
    async for engine in open_engine():
        async with AsyncSession(engine, expire_on_commit=False) as session:
            dashboard = await seed_dashboard(session)
            dashboard.is_public = True
            dashboard.public_token = "tok-sqlite-keep"
            dashboard.theme_json = {"mode": "dark"}
            node = await seed_node(session, dashboard, client_key="orig-twin")
            binding = await seed_binding(session, node, index=0)
            await session.flush()

            await dashboard_service.update_dashboard(
                session,
                dashboard_id=dashboard.id,
                payload=DashboardUpdateIn(
                    name="改坏的标题",
                    theme_json={"mode": "light"},
                    expected_version=dashboard.row_version,
                ),
            )
            snaps = await snapshot_service.list_snapshots(
                session, dashboard_id=dashboard.id, limit=10
            )
            assert len(snaps.items) == 1
            assert snaps.items[0].source_action == "pre_update"
            assert snaps.items[0].row_version == 1

            restored = await snapshot_service.restore_snapshot(
                session,
                dashboard_id=dashboard.id,
                snapshot_id=snaps.items[0].id,
                payload=SnapshotRestoreIn(
                    expected_version=dashboard.row_version
                ),
                context=CONTEXT,
                caller_id=None,
            )
            assert restored.saved_version == 3
            assert restored.dashboard.name == "主屏"
            assert restored.dashboard.theme_json == {"mode": "dark"}
            assert restored.dashboard.nodes[0].id == node.id
            assert restored.dashboard.nodes[0].bindings[0].id == binding.id
            assert dashboard.public_token == "tok-sqlite-keep"
            all_snaps = await snapshot_service.list_snapshots(
                session, dashboard_id=dashboard.id, limit=10
            )
            assert len(all_snaps.items) == 2
            paged = await snapshot_service.list_snapshots(
                session,
                dashboard_id=dashboard.id,
                limit=1,
                cursor=all_snaps.items[0].id,
            )
            assert len(paged.items) == 1
            assert paged.items[0].id == snaps.items[0].id

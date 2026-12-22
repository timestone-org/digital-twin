"""验证 DT-04 大屏统一候选修改检查的差异、重映射、台账与联动引用契约。"""

from __future__ import annotations

import uuid
from copy import deepcopy
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas.snapshot import CandidateCheckIn
from platform_server.apps.dashboard.services import (
    StaticPointCatalog,
    ValidationContext,
    candidate_check,
    candidate_refs,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.state import DashboardState
from platform_server.apps.dataset.services.record_read import LatestByCode

_VALID_POINT_KEY = (  # 符合 {source_id}:{point_code} 契约的测试点位键
    "0198f0c0-0000-7000-8000-000000000001:b1_p"
)


def _sample_dashboard_and_state() -> tuple[Dashboard, DashboardState]:
    """构造带主题、联动规则、2D 节点与绑定的候选检查测试大屏状态。"""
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
            }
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


async def test_dt04_candidate_check_edits_impacts_dataset_and_interactions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证候选检查统一输出局部编辑重映射、共享样式提示、台账与联动引用结果。

    Args: monkeypatch。
    """
    dashboard, state = _sample_dashboard_and_state()
    twin_node = state.nodes[0]
    target_dash_id = uuid.UUID(
        dashboard.chrome_json["interactions"][1]["action"]["target"]
    )
    session = AsyncMock(spec=AsyncSession)
    exec_result = MagicMock()
    exec_result.all.return_value = [(target_dash_id, False)]
    session.execute.return_value = exec_result

    monkeypatch.setattr(
        candidate_check, "require_dashboard", AsyncMock(return_value=dashboard)
    )
    monkeypatch.setattr(
        candidate_check, "load_state", AsyncMock(return_value=state)
    )
    monkeypatch.setattr(
        candidate_refs.record_read,
        "read_latest_by_code",
        AsyncMock(
            return_value=LatestByCode(
                ts=None,
                values={},
                column_keys=frozenset({"p2"}),
                collect_mode="aggregate",
                collect_interval_ms=60_000,
                is_enabled=True,
            )
        ),
    )
    context = ValidationContext(
        catalog=load_module_catalog(),
        points=StaticPointCatalog({_VALID_POINT_KEY}),
    )
    payload = CandidateCheckIn.model_validate(
        {
            "expected_version": 5,
            "edits": [
                {
                    "node_id": str(twin_node.id),
                    "twin2d_ops": [
                        {
                            "target": "style_prim",
                            "style_id": "boiler",
                            "prim_id": "p_lbl",
                            "patch": {"at": {"top": 36}},
                        }
                    ],
                }
            ],
            "dashboard": {"name": "新标题"},
        }
    )
    report = await candidate_check.check_candidate(
        session,
        dashboard_id=dashboard.id,
        payload=payload,
        context=context,
    )
    assert report.is_ready is True
    assert report.blocking_issues == []
    assert report.changes.updated_node_ids == [str(twin_node.id)]
    assert report.changes.metadata_fields == ["name"]
    assert len(report.style_impacts) == 1
    warning_codes = {item.code for item in report.warnings}
    assert "shared_style_multi_node_impact" in warning_codes
    assert "dataset_table_no_sample" in warning_codes
    assert "navigate_target_unpublished" in warning_codes
    assert len(report.interaction_refs) == 2


async def test_dt04_candidate_check_blocks_version_dataset_and_interactions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证版本冲突、删已绑节点、非法台账与失效联动引用均归入阻断项。

    Args: monkeypatch。
    """
    dashboard, state = _sample_dashboard_and_state()
    twin_node = state.nodes[0]
    missing_dash_id = uuid.uuid4()
    session = AsyncMock(spec=AsyncSession)
    exec_result = MagicMock()
    exec_result.all.return_value = []
    session.execute.return_value = exec_result

    monkeypatch.setattr(
        candidate_check, "require_dashboard", AsyncMock(return_value=dashboard)
    )
    monkeypatch.setattr(
        candidate_check, "load_state", AsyncMock(return_value=state)
    )
    monkeypatch.setattr(
        candidate_refs.record_read,
        "read_latest_by_code",
        AsyncMock(return_value=None),
    )
    context = ValidationContext(
        catalog=load_module_catalog(),
        points=StaticPointCatalog(),
    )
    new_node_id = uuid.uuid4()
    payload = CandidateCheckIn.model_validate(
        {
            "expected_version": 4,
            "nodes": [
                {
                    "id": str(new_node_id),
                    "client_key": "new-card",
                    "module_type": "text-block",
                    "x_px": 0,
                    "y_px": 0,
                    "width_px": 200,
                    "height_px": 100,
                    "bindings": [
                        {
                            "field_key": "text",
                            "source_kind": "dataset",
                            "detail_json": {"dataset_key": "ds:missing:col"},
                        }
                    ],
                }
            ],
            "dashboard": {
                "chrome_json": {
                    "interactions": [
                        {
                            "source": {"nodeId": str(twin_node.id)},
                            "action": {
                                "type": "show",
                                "targets": [str(uuid.uuid4())],
                            },
                        },
                        {
                            "source": {"nodeId": str(new_node_id)},
                            "action": {
                                "type": "navigate",
                                "target": str(missing_dash_id),
                            },
                        },
                    ]
                }
            },
        }
    )
    report = await candidate_check.check_candidate(
        session,
        dashboard_id=dashboard.id,
        payload=payload,
        context=context,
    )
    assert report.is_ready is False
    blocking_codes = {item.code for item in report.blocking_issues}
    assert "version_conflict" in blocking_codes
    assert "dataset_table_not_found" in blocking_codes
    assert "interaction_source_node_not_found" in blocking_codes
    assert "interaction_target_node_not_found" in blocking_codes
    assert "navigate_target_not_found" in blocking_codes
    assert str(new_node_id) in report.changes.added_node_ids
    assert str(twin_node.id) in report.changes.removed_node_ids
    assert any(
        item.code == "removed_node_had_bindings" for item in report.warnings
    )


async def test_dt04_candidate_check_covers_remaps_errors_and_layout_updates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证候选检查覆盖重映射、非法编辑、重复 ID、更新差异与空载荷校验。

    Args: monkeypatch。
    """
    dashboard, state = _sample_dashboard_and_state()
    twin_node = state.nodes[0]
    modal_node = state.nodes[1]
    twin_bind = state.bindings[0]
    cmp_bind = DashboardBinding(
        id=uuid.uuid4(),
        node_id=twin_node.id,
        field_key="nodeStatus[0].status",
        source_kind="computed",
        compute_json={"op": "sum", "inputs": ["nodeValues[0].value"]},
        created_at=twin_bind.created_at,
        updated_at=twin_bind.updated_at,
    )
    rich_state = DashboardState(
        nodes=state.nodes, bindings=[twin_bind, cmp_bind]
    )
    session = AsyncMock(spec=AsyncSession)
    exec_result = MagicMock()
    exec_result.all.return_value = [
        (
            uuid.UUID(
                dashboard.chrome_json["interactions"][1]["action"]["target"]
            ),
            True,
        )
    ]
    session.execute.return_value = exec_result
    monkeypatch.setattr(
        candidate_check, "require_dashboard", AsyncMock(return_value=dashboard)
    )
    monkeypatch.setattr(
        candidate_check, "load_state", AsyncMock(return_value=rich_state)
    )
    context = ValidationContext(
        catalog=load_module_catalog(),
        points=StaticPointCatalog({_VALID_POINT_KEY}),
    )

    with pytest.raises(ValueError, match="不可同时传入"):
        CandidateCheckIn.model_validate(
            {
                "edits": [{"node_id": str(twin_node.id), "geometry": {"x": 5}}],
                "nodes": [],
            }
        )

    swapped = deepcopy(twin_node.config_json["twin2d"])
    swapped["nodes"] = [swapped["nodes"][1], swapped["nodes"][0]]
    remap_report = await candidate_check.check_candidate(
        session,
        dashboard_id=dashboard.id,
        payload=CandidateCheckIn.model_validate(
            {
                "edits": [
                    {
                        "node_id": str(twin_node.id),
                        "set_config": {"twin2d": swapped},
                    },
                    {"node_id": str(uuid.uuid4()), "geometry": {"x": 1}},
                    {
                        "node_id": str(modal_node.id),
                        "patch_config": {"unknownField": 1},
                    },
                ]
            }
        ),
        context=context,
    )
    assert len(remap_report.binding_remaps) >= 2
    assert any(
        item.code == "node_not_found" for item in remap_report.blocking_issues
    )
    assert any(
        item.code == "invalid_edit" for item in remap_report.blocking_issues
    )

    deleted_b1 = deepcopy(twin_node.config_json["twin2d"])
    deleted_b1["nodes"] = [deleted_b1["nodes"][1]]
    block_remap = await candidate_check.check_candidate(
        session,
        dashboard_id=dashboard.id,
        payload=CandidateCheckIn.model_validate(
            {
                "edits": [
                    {
                        "node_id": str(twin_node.id),
                        "set_config": {"twin2d": deleted_b1},
                    }
                ]
            }
        ),
        context=context,
    )
    assert any(
        item.code == "binding_remap_deleted_target"
        for item in block_remap.blocking_issues
    )

    idle_report = await candidate_check.check_candidate(
        session,
        dashboard_id=dashboard.id,
        payload=CandidateCheckIn(),
        context=context,
    )
    assert idle_report.changes.updated_node_ids == []

    dup_id = str(modal_node.id)
    dup_report = await candidate_check.check_candidate(
        session,
        dashboard_id=dashboard.id,
        payload=CandidateCheckIn.model_validate(
            {
                "nodes": [
                    {
                        "id": dup_id,
                        "module_type": "text-block",
                        "x_px": 0,
                        "y_px": 0,
                        "width_px": 100,
                        "height_px": 100,
                    },
                    {
                        "id": dup_id,
                        "module_type": "text-block",
                        "x_px": 10,
                        "y_px": 10,
                        "width_px": 100,
                        "height_px": 100,
                    },
                ]
            }
        ),
        context=context,
    )
    assert any(
        item.code == "duplicate_id" for item in dup_report.blocking_issues
    )

    upd_report = await candidate_check.check_candidate(
        session,
        dashboard_id=dashboard.id,
        payload=CandidateCheckIn.model_validate(
            {
                "nodes": [
                    {
                        "id": str(twin_node.id),
                        "client_key": "twin-main",
                        "module_type": "twin-2d-view",
                        "x_px": 50,
                        "y_px": 0,
                        "width_px": 1200,
                        "height_px": 720,
                        "bindings": [
                            {
                                "id": str(twin_bind.id),
                                "field_key": "nodeValues[0].value",
                                "source_kind": "static",
                                "static_value_json": 9,
                            }
                        ],
                    },
                    {
                        "id": str(modal_node.id),
                        "client_key": "info-modal",
                        "module_type": "text-block",
                        "x_px": 100,
                        "y_px": 100,
                        "width_px": 400,
                        "height_px": 200,
                    },
                ]
            }
        ),
        context=context,
    )
    assert str(twin_node.id) in upd_report.changes.updated_node_ids
    assert f"{twin_node.id}:nodeValues[0].value" in (
        upd_report.changes.updated_binding_keys
    )


async def test_dt04_candidate_refs_covers_dataset_and_interaction_edges(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证台账列缺失/格式错误与全部联动动作分支均被准确诊断。

    Args: monkeypatch。
    """
    dashboard, state = _sample_dashboard_and_state()
    modal_node = state.nodes[1]
    bad_ds_1 = DashboardBinding(
        id=uuid.uuid4(),
        node_id=modal_node.id,
        field_key="text",
        source_kind="dataset",
        detail_json={"dataset_key": "not-ds"},
        created_at=modal_node.created_at,
        updated_at=modal_node.updated_at,
    )
    bad_ds_2 = DashboardBinding(
        id=uuid.uuid4(),
        node_id=modal_node.id,
        field_key="text",
        source_kind="dataset",
        detail_json={"dataset_key": "ds:steam:wrong_col"},
        created_at=modal_node.created_at,
        updated_at=modal_node.updated_at,
    )
    session = AsyncMock(spec=AsyncSession)
    pub_dash_id = uuid.uuid4()
    exec_result = MagicMock()
    exec_result.all.return_value = [(pub_dash_id, True)]
    session.execute.return_value = exec_result
    monkeypatch.setattr(
        candidate_check, "require_dashboard", AsyncMock(return_value=dashboard)
    )
    monkeypatch.setattr(
        candidate_check,
        "load_state",
        AsyncMock(
            return_value=DashboardState(
                nodes=state.nodes, bindings=[bad_ds_1, bad_ds_2]
            )
        ),
    )
    monkeypatch.setattr(
        candidate_refs.record_read,
        "read_latest_by_code",
        AsyncMock(
            return_value=LatestByCode(
                ts=datetime.now(UTC),
                values={"ok": 1},
                column_keys=frozenset({"ok"}),
                collect_mode="aggregate",
                collect_interval_ms=60_000,
                is_enabled=True,
            )
        ),
    )
    context = ValidationContext(
        catalog=load_module_catalog(), points=StaticPointCatalog()
    )
    bad_list_report = await candidate_check.check_candidate(
        session,
        dashboard_id=dashboard.id,
        payload=CandidateCheckIn.model_validate(
            {"dashboard": {"chrome_json": {"interactions": "not-a-list"}}}
        ),
        context=context,
    )
    assert any(
        item.code == "interaction_list_invalid"
        for item in bad_list_report.blocking_issues
    )

    rich_interactions = [
        "bad-rule",
        {
            "source": {"nodeId": "twin-main"},
            "action": {
                "type": "setActive",
                "groups": [{"targets": ["info-modal", "missing-key"]}],
            },
        },
        {
            "source": {"nodeId": ""},
            "action": {
                "type": "navigateByValue",
                "routes": [
                    {"target": ""},
                    {"target": "not-a-uuid"},
                    {"target": str(pub_dash_id)},
                ],
            },
        },
        {
            "source": {"nodeId": "info-modal"},
            "action": {"type": "customUnknown"},
        },
    ]
    edge_report = await candidate_check.check_candidate(
        session,
        dashboard_id=dashboard.id,
        payload=CandidateCheckIn.model_validate(
            {"dashboard": {"chrome_json": {"interactions": rich_interactions}}}
        ),
        context=context,
    )
    codes = {item.code for item in edge_report.blocking_issues}
    assert "dataset_key_invalid" in codes
    assert "dataset_column_not_found" in codes
    assert "interaction_rule_invalid" in codes
    assert "interaction_source_node_not_found" in codes
    assert "interaction_target_node_not_found" in codes
    assert "navigate_target_invalid" in codes

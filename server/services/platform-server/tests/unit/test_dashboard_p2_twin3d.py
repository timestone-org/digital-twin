"""验证 3D 实体局部查询、编辑、语义诊断、绑定重排与受控预览覆盖（DT-15）。"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import NotFound, ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.errors import VersionConflict
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.twin3d_ops import (
    Twin3dInspectIn,
    Twin3dOpIn,
    Twin3dOpsIn,
)
from platform_server.apps.dashboard.services import (
    load_module_catalog,
    twin3d_service,
)
from platform_server.apps.dashboard.services.state import load_state
from platform_server.apps.dashboard.services.twin3d_diagnostics import (
    collect_twin3d_issues,
)
from platform_server.apps.dashboard.services.validation import ValidationContext
from platform_server.apps.mcp.preview import (
    Twin3dPreviewOptions,
    apply_twin3d_preview_overrides,
)
from unit.dashboard_sqlite import dashboard_sqlite_session


class _StubPoints:
    """测试用点位目录桩。"""

    async def known_node_keys(self, node_keys: Iterable[str]) -> set[str]:
        """将全部请求点位键视为存在。Args: node_keys。"""
        return set(node_keys)


def _sample_twin_doc() -> dict[str, Any]:
    """构造含部件、相机、锚点、信息牌、流线、变量与动画的 3D 子文档。"""
    return {
        "model": {
            "asset": "/oss/models/11111111-1111-4111-8111-111111111111",
            "animations": {
                "enabled": True,
                "controls": [
                    {"clip": "fan_spin", "name": "风机旋转"},
                    {"clip": "valve_open", "name": "阀门开度"},
                ],
            },
            "effect": {
                "enabled": True,
                "effectId": "eff-1",
                "variables": [
                    {"key": "heat", "label": "热负荷", "mode": "point"},
                    {"key": "flowRate", "label": "流速", "mode": "point"},
                ],
            },
        },
        "viewpoints": {"items": ["cam-1"]},
        "roamTour": {"enabled": False, "items": ["cam-1"]},
        "folders": [
            {"id": "f-parts", "kind": "parts", "itemIds": ["part-1"]},
        ],
        "cameras": [
            {"id": "cam-1", "name": "主视点", "position": [10, 10, 10]},
            {"id": "cam-2", "name": "锅炉特写", "position": [3, 4, 5]},
        ],
        "parts": [
            {
                "id": "part-1",
                "name": "主炉体",
                "parentId": "",
                "tint": {
                    "mode": "stops",
                    "stops": [{"match": "range", "from": 0, "to": 100}],
                },
                "detail": {"fields": [{"key": "temp", "label": "温度"}]},
            },
            {
                "id": "part-2",
                "name": "给水泵",
                "parentId": "part-1",
                "tint": {
                    "mode": "stops",
                    "stops": [{"match": "range", "from": 0, "to": 50}],
                },
                "detail": {"fields": [{"key": "rpm", "label": "转速"}]},
            },
        ],
        "anchors": [
            {"id": "anc-1", "name": "入口测点", "detailPartId": "part-1"},
            {"id": "anc-2", "name": "出口测点", "detailPartId": "part-2"},
        ],
        "panels": [
            {
                "id": "pan-1",
                "name": "状态牌",
                "anchorId": "anc-1",
                "fields": [
                    {
                        "key": "p",
                        "label": "压力",
                        "kind": "bar",
                        "min": 0,
                        "max": 10,
                    }
                ],
            }
        ],
        "arrows": [{"id": "arr-1", "name": "进水箭头"}],
        "flows": [
            {
                "id": "flow-1",
                "name": "主蒸汽流",
                "pathAnchors": ["anc-1", "anc-2"],
            }
        ],
    }


async def _seed_twin3d(
    session: AsyncSession,
) -> tuple[Dashboard, DashboardNode, DashboardNode, list[DashboardBinding]]:
    """创建含 3D 孪生节点、普通文本节点及 3D 绑定的测试数据。Args: session。"""
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(), name="3D 测试项目", created_at=now, updated_at=now
    )
    session.add(project)
    await session.flush()
    dash = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="3D 大屏",
        created_at=now,
        updated_at=now,
    )
    session.add(dash)
    await session.flush()
    node_3d = DashboardNode(
        id=uuid7(),
        dashboard_id=dash.id,
        module_type="twin-view",
        x_px=0,
        y_px=0,
        width_px=1200,
        height_px=800,
        config_json={"twin": _sample_twin_doc()},
        created_at=now,
        updated_at=now,
    )
    node_text = DashboardNode(
        id=uuid7(),
        dashboard_id=dash.id,
        module_type="text-card",
        x_px=0,
        y_px=0,
        width_px=200,
        height_px=100,
        config_json={},
        created_at=now,
        updated_at=now,
    )
    session.add_all([node_3d, node_text])
    await session.flush()
    src_id = uuid7()
    bindings = [
        DashboardBinding(
            id=uuid7(),
            node_id=node_3d.id,
            field_key="partValues[0].value",
            source_kind="opcua",
            node_key=f"{src_id}:p1",
            created_at=now,
            updated_at=now,
        ),
        DashboardBinding(
            id=uuid7(),
            node_id=node_3d.id,
            field_key="partValues[1].value",
            source_kind="opcua",
            node_key=f"{src_id}:p2",
            created_at=now,
            updated_at=now,
        ),
        DashboardBinding(
            id=uuid7(),
            node_id=node_3d.id,
            field_key="anchorValues[0].value",
            source_kind="opcua",
            node_key=f"{src_id}:a1",
            created_at=now,
            updated_at=now,
        ),
        DashboardBinding(
            id=uuid7(),
            node_id=node_3d.id,
            field_key="modelEffectValues[0].value",
            source_kind="opcua",
            node_key=f"{src_id}:heat",
            created_at=now,
            updated_at=now,
        ),
    ]
    session.add_all(bindings)
    await session.flush()
    return dash, node_3d, node_text, bindings


@pytest.mark.asyncio
async def test_twin3d_inspect_sections_folders_and_validation() -> None:
    """验证 3D 实体局部查询、文件夹过滤、单例节读取与错误拦截（DT-15）。"""
    async with dashboard_sqlite_session() as session:
        dash, node_3d, node_text, _ = await _seed_twin3d(session)
        overview = await twin3d_service.inspect_twin3d(
            session,
            dashboard_id=dash.id,
            payload=Twin3dInspectIn(node_id=node_3d.id),
        )
        assert overview.document_source == "saved_document"
        assert overview.base_version == 1
        assert overview.section_counts["parts"] == 2
        assert overview.section_counts["variables"] == 2
        assert overview.section_counts["animations"] == 2
        assert overview.issues == []
        assert len(overview.binding_rows) >= 8

        filtered = await twin3d_service.inspect_twin3d(
            session,
            dashboard_id=dash.id,
            payload=Twin3dInspectIn(
                node_id=node_3d.id, section="parts", folder_id="f-parts"
            ),
        )
        assert [item.entity_id for item in filtered.entities] == ["part-1"]

        single = await twin3d_service.inspect_twin3d(
            session,
            dashboard_id=dash.id,
            payload=Twin3dInspectIn(
                node_id=node_3d.id, section="cameras", entity_id="cam-2"
            ),
        )
        assert isinstance(single.detail, dict)
        assert single.detail["name"] == "锅炉特写"

        singleton = await twin3d_service.inspect_twin3d(
            session,
            dashboard_id=dash.id,
            payload=Twin3dInspectIn(node_id=node_3d.id, section="roam"),
        )
        assert isinstance(singleton.detail, dict)
        assert singleton.detail["items"] == ["cam-1"]

        with pytest.raises(ValidationFailed):
            await twin3d_service.inspect_twin3d(
                session,
                dashboard_id=dash.id,
                payload=Twin3dInspectIn(
                    node_id=node_3d.id, section="model", entity_id="x"
                ),
            )
        with pytest.raises(NotFound):
            await twin3d_service.inspect_twin3d(
                session,
                dashboard_id=dash.id,
                payload=Twin3dInspectIn(
                    node_id=node_3d.id, section="parts", entity_id="missing"
                ),
            )
        with pytest.raises(ValidationFailed):
            await twin3d_service.inspect_twin3d(
                session,
                dashboard_id=dash.id,
                payload=Twin3dInspectIn(node_id=node_text.id),
            )


@pytest.mark.asyncio
async def test_twin3d_ops_local_edits_and_binding_remap() -> None:
    """验证 3D 实体局部增删改重排与 9 类受管绑定自动重映射（DT-15）。"""
    context = ValidationContext(
        catalog=load_module_catalog(), points=_StubPoints()
    )
    async with dashboard_sqlite_session() as session:
        dash, node_3d, _, _ = await _seed_twin3d(session)
        dry = await twin3d_service.apply_twin3d_ops(
            session,
            dashboard_id=dash.id,
            payload=Twin3dOpsIn(
                expected_version=1,
                node_id=node_3d.id,
                is_dry_run=True,
                ops=[
                    Twin3dOpIn(
                        action="reorder_entities",
                        section="parts",
                        ordered_ids=["part-2", "part-1"],
                    ),
                    Twin3dOpIn(
                        action="reorder_entities",
                        section="variables",
                        ordered_ids=["flowRate", "heat"],
                    ),
                ],
            ),
            context=context,
            caller_id=uuid7(),
        )
        assert dry.is_dry_run is True
        assert dry.saved_version is None
        assert len(dry.binding_remaps) == 3
        assert dash.row_version == 1

        saved = await twin3d_service.apply_twin3d_ops(
            session,
            dashboard_id=dash.id,
            payload=Twin3dOpsIn(
                expected_version=1,
                node_id=node_3d.id,
                ops=[
                    Twin3dOpIn(
                        action="reorder_entities",
                        section="parts",
                        ordered_ids=["part-2", "part-1"],
                    ),
                    Twin3dOpIn(
                        action="update_entity",
                        section="cameras",
                        entity_id="cam-2",
                        payload={"name": "锅炉新特写"},
                    ),
                    Twin3dOpIn(
                        action="add_entity",
                        section="anchors",
                        payload={"id": "anc-3", "name": "新增锚点"},
                    ),
                    Twin3dOpIn(
                        action="delete_entity",
                        section="arrows",
                        entity_id="arr-1",
                    ),
                    Twin3dOpIn(
                        action="add_entity",
                        section="animations",
                        payload={"clip": "pump_run", "name": "水泵运行"},
                    ),
                    Twin3dOpIn(
                        action="patch_singleton",
                        section="viewpoints",
                        payload={"items": ["cam-1", "cam-2"]},
                    ),
                ],
            ),
            context=context,
            caller_id=uuid7(),
        )
        assert saved.saved_version == 2
        assert len(saved.binding_remaps) == 2
        state = await load_state(session, dash.id)
        remapped = {
            binding.node_key.split(":")[1]: binding.field_key
            for binding in state.bindings_of(node_3d.id)
            if binding.node_key
        }
        assert remapped["p2"] == "partValues[0].value"
        assert remapped["p1"] == "partValues[1].value"

        with pytest.raises(VersionConflict):
            await twin3d_service.apply_twin3d_ops(
                session,
                dashboard_id=dash.id,
                payload=Twin3dOpsIn(
                    expected_version=1,
                    node_id=node_3d.id,
                    ops=[
                        Twin3dOpIn(
                            action="patch_singleton",
                            section="roam",
                            payload={"enabled": False},
                        )
                    ],
                ),
                context=context,
                caller_id=None,
            )

        with pytest.raises(ValidationFailed):
            await twin3d_service.apply_twin3d_ops(
                session,
                dashboard_id=dash.id,
                payload=Twin3dOpsIn(
                    expected_version=2,
                    node_id=node_3d.id,
                    ops=[
                        Twin3dOpIn(
                            action="add_entity",
                            section="cameras",
                            payload={"id": "cam-1", "name": "重复"},
                        )
                    ],
                ),
                context=context,
                caller_id=None,
            )


def test_twin3d_diagnostics_and_preview_overrides() -> None:
    """验证 3D 语义诊断覆盖全部失效引用类型及内存预览相机与特效覆盖。"""
    broken_twin: dict[str, Any] = {
        "model": {
            "asset": "/oss/models/test",
            "effect": {
                "enabled": True,
                "effectId": "",
                "variables": [
                    {"key": "v1", "mode": "point"},
                    {"key": "v1", "mode": "point"},
                ],
            },
        },
        "viewpoints": {"items": ["no-cam"]},
        "roamTour": {"enabled": True, "items": ["no-cam"]},
        "cameras": [{"id": "c1"}, {"id": "c1"}],
        "parts": [
            {
                "id": "p1",
                "parentId": "p2",
                "click": {"viewSource": "camera", "cameraId": "bad-cam"},
                "detail": {
                    "stylePanelId": "bad-pan",
                    "fields": [{"key": "f1"}, {"key": "f1"}],
                },
                "tint": {"mode": "stops", "stops": []},
            },
            {
                "id": "p2",
                "parentId": "p1",
                "tint": {
                    "mode": "stops",
                    "stops": [{"match": "range", "from": 10, "to": 5}],
                },
            },
            {"id": "p3", "parentId": "ghost-parent"},
            {"id": "d1", "parentId": ""},
            {"id": "d2", "parentId": "d1"},
            {"id": "d3", "parentId": "d2"},
            {"id": "d4", "parentId": "d3"},
            {"id": "d5", "parentId": "d4"},
            {"id": "d6", "parentId": "d5"},
        ],
        "anchors": [{"id": "a1", "detailPartId": "ghost-part"}],
        "panels": [
            {
                "id": "pan1",
                "anchorId": "ghost-anchor",
                "cameraIds": ["bad-cam"],
                "fields": [
                    {"key": "k1", "kind": "bar", "min": 10, "max": 5},
                    {"key": "k1", "kind": "text"},
                ],
            }
        ],
        "flows": [{"id": "fl1", "pathAnchors": ["a1", "ghost-a"]}],
    }
    kinds = {issue.kind for issue in collect_twin3d_issues(broken_twin)}
    assert {
        "duplicate-id",
        "duplicate-field-key",
        "dangling-camera",
        "roam-too-short",
        "dangling-anchor",
        "flow-too-short",
        "dangling-anchor-detail",
        "dangling-part-camera",
        "dangling-part-parent",
        "part-parent-cycle",
        "part-parent-too-deep",
        "dangling-panel-style",
        "tint-no-stops",
        "tint-empty-range",
        "panel-empty-range",
        "model-effect-missing-id",
        "model-effect-orphan-vars",
        "model-effect-duplicate-var",
    }.issubset(kinds)

    orphan_issues = collect_twin3d_issues(
        {"model": {"asset": "", "effect": {"enabled": True, "effectId": "e1"}}}
    )
    assert orphan_issues[0].kind == "model-effect-orphan"

    node_id = uuid.uuid4()
    doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 1,
        "nodes": [
            {
                "id": str(node_id),
                "module_type": "twin-view",
                "config_json": {"twin": _sample_twin_doc()},
            }
        ],
    }
    overridden = apply_twin3d_preview_overrides(
        doc,
        Twin3dPreviewOptions(
            node_id=node_id,
            camera_id="cam-2",
            allow_model_assets=True,
            animation_time_s=1.5,
            effect_states={"heat": 0.85},
        ),
    )
    twin_after = cast(
        dict[str, Any],
        cast(list[dict[str, Any]], overridden["nodes"])[0]["config_json"][
            "twin"
        ],
    )
    cameras_after = cast(list[dict[str, Any]], twin_after["cameras"])
    assert cameras_after[0]["isDefault"] is False
    assert cameras_after[1]["isDefault"] is True
    assert "initialCameraId" not in twin_after.get("viewpoints", {})
    assert twin_after["model"]["effect"]["variables"][0]["mode"] == "static"
    assert twin_after["model"]["effect"]["variables"][0]["staticValue"] == 0.85
    orig_twin = cast(
        dict[str, Any],
        cast(list[dict[str, Any]], doc["nodes"])[0]["config_json"]["twin"],
    )
    assert (
        "isDefault" not in cast(list[dict[str, Any]], orig_twin["cameras"])[0]
    )
    assert "initialCameraId" not in orig_twin["viewpoints"]


def test_twin3d_preview_camera_override_switches_default_and_fallback() -> None:
    """验证 3D 预览相机覆盖切换默认视点并兼容缺省下标标识。"""
    node_id = uuid.uuid4()
    doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 1,
        "nodes": [
            {
                "id": str(node_id),
                "module_type": "twin-view",
                "config_json": {
                    "twin": {
                        "cameras": [
                            {
                                "id": "cam-1",
                                "name": "主视点",
                                "position": [10, 10, 10],
                                "target": [0, 0, 0],
                                "fov": 45,
                                "isDefault": True,
                            },
                            {
                                "id": "cam-2",
                                "name": "锅炉特写",
                                "position": [3, 4, 5],
                                "target": [0, 0, 0],
                                "fov": 45,
                                "isDefault": False,
                            },
                        ]
                    }
                },
            }
        ],
    }
    overridden = apply_twin3d_preview_overrides(
        doc,
        Twin3dPreviewOptions(
            node_id=node_id, camera_id="cam-2", allow_model_assets=True
        ),
    )
    twin_after = cast(
        dict[str, Any],
        cast(list[dict[str, Any]], overridden["nodes"])[0]["config_json"][
            "twin"
        ],
    )
    assert twin_after["cameras"][0]["isDefault"] is False
    assert twin_after["cameras"][1]["isDefault"] is True
    assert "viewpoints" not in twin_after
    orig_cameras = cast(
        list[dict[str, Any]],
        cast(list[dict[str, Any]], doc["nodes"])[0]["config_json"]["twin"][
            "cameras"
        ],
    )
    assert orig_cameras[0]["isDefault"] is True
    assert orig_cameras[1]["isDefault"] is False

    fallback_doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 1,
        "nodes": [
            {
                "id": str(node_id),
                "module_type": "twin-view",
                "config_json": {
                    "twin": {
                        "cameras": [
                            "ignored",
                            {
                                "id": "  ",
                                "name": "二号视角",
                                "isDefault": False,
                            },
                            {"name": "三号视角", "isDefault": True},
                        ]
                    }
                },
            }
        ],
    }
    fallback_out = apply_twin3d_preview_overrides(
        fallback_doc,
        Twin3dPreviewOptions(node_id=node_id, camera_id="camera-1"),
    )
    fallback_cameras = cast(
        list[Any],
        cast(list[dict[str, Any]], fallback_out["nodes"])[0]["config_json"][
            "twin"
        ]["cameras"],
    )
    assert fallback_cameras[1]["isDefault"] is True
    assert fallback_cameras[2]["isDefault"] is False


def test_twin3d_preview_camera_override_preserves_defaults_when_unmatched() -> (
    None
):
    """验证 3D 预览指定未知相机标识或缺少相机列表时保留原默认状态。"""
    node_id = uuid.uuid4()
    doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 1,
        "nodes": [
            {
                "id": str(node_id),
                "module_type": "twin-view",
                "config_json": {
                    "twin": {
                        "cameras": [
                            {"id": "cam-1", "isDefault": True},
                            {"id": "cam-2", "isDefault": False},
                        ]
                    }
                },
            }
        ],
    }
    overridden = apply_twin3d_preview_overrides(
        doc,
        Twin3dPreviewOptions(node_id=node_id, camera_id="missing"),
    )
    twin_after = cast(
        dict[str, Any],
        cast(list[dict[str, Any]], overridden["nodes"])[0]["config_json"][
            "twin"
        ],
    )
    assert twin_after["cameras"][0]["isDefault"] is True
    assert twin_after["cameras"][1]["isDefault"] is False
    assert "viewpoints" not in twin_after

    blank_out = apply_twin3d_preview_overrides(
        doc,
        Twin3dPreviewOptions(node_id=node_id, camera_id="   "),
    )
    blank_twin = cast(
        dict[str, Any],
        cast(list[dict[str, Any]], blank_out["nodes"])[0]["config_json"][
            "twin"
        ],
    )
    assert blank_twin["cameras"][0]["isDefault"] is True
    assert blank_twin["cameras"][1]["isDefault"] is False

    no_cameras_doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 1,
        "nodes": [
            {
                "id": str(node_id),
                "module_type": "twin-view",
                "config_json": {"twin": {}},
            }
        ],
    }
    no_cameras_out = apply_twin3d_preview_overrides(
        no_cameras_doc,
        Twin3dPreviewOptions(node_id=node_id, camera_id="cam-1"),
    )
    assert (
        cast(list[dict[str, Any]], no_cameras_out["nodes"])[0]["config_json"][
            "twin"
        ]
        == {}
    )

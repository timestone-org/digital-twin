"""验证 2D 内部图元按分组自动对齐与可复用样式治理（DT-09）。"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, cast

import pytest

from lib.errors import ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dAlignGroupIn,
    Twin2dAlignIn,
    Twin2dStyleManageIn,
)
from platform_server.apps.dashboard.services import twin2d_layout_service
from unit.dashboard_sqlite import dashboard_sqlite_session


def _six_boiler_scene() -> dict[str, Any]:
    """构造 6 台设备共用 1 套样式且内部图元错位的 2D 测试场景。"""
    return {
        "version": 1,
        "styles": [
            {
                "id": "unit_card",
                "name": "通用锅炉卡",
                "size": {"w": 220, "h": 130},
                "slots": [
                    {"key": "pressure", "label": "压力", "unit": "MPa"},
                    {"key": "flow", "label": "流量", "unit": "t/h"},
                ],
                "prims": [
                    {
                        "id": "p_title",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 12, "top": 10},
                        "size": {"w": 80, "h": 22},
                        "font": {"size": 14},
                        "src": {"kind": "label"},
                    },
                    {
                        "id": "p_status",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 150, "top": 17},
                        "size": {"w": 52, "h": 18},
                        "font": {"size": 12},
                        "src": {"kind": "lit", "text": "运行"},
                    },
                    {
                        "id": "p_p_lbl",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 14, "top": 48},
                        "size": {"w": 44, "h": 18},
                        "font": {"size": 12},
                        "src": {"kind": "lit", "text": "压力"},
                    },
                    {
                        "id": "p_p_val",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 76, "top": 52},
                        "size": {"w": 66, "h": 18},
                        "font": {"size": 12},
                        "src": {"kind": "slot", "slot": "pressure"},
                    },
                    {
                        "id": "p_p_unit",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 155, "top": 46},
                        "size": {"w": 36, "h": 18},
                        "font": {"size": 12},
                        "src": {"kind": "lit", "text": "MPa"},
                    },
                    {
                        "id": "p_f_lbl",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 20, "top": 80},
                        "size": {"w": 44, "h": 18},
                        "font": {"size": 12},
                        "src": {"kind": "lit", "text": "流量"},
                    },
                    {
                        "id": "p_f_val",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 90, "top": 86},
                        "size": {"w": 66, "h": 18},
                        "font": {"size": 12},
                        "src": {"kind": "slot", "slot": "flow"},
                    },
                    {
                        "id": "p_f_unit",
                        "kind": "txt",
                        "at": {"kind": "abs", "left": 168, "top": 78},
                        "size": {"w": 36, "h": 18},
                        "font": {"size": 12},
                        "src": {"kind": "lit", "text": "t/h"},
                    },
                ],
            }
        ],
        "nodes": [
            {
                "id": f"boiler_{index}",
                "label": f"{index}号锅炉",
                "styleId": "unit_card",
                "x": 40 + (index - 1) * 260,
                "y": 100,
            }
            for index in range(1, 7)
        ],
        "edges": [],
    }


async def _seed_twin2d_dashboard(
    session: Any,
) -> tuple[Dashboard, DashboardNode]:
    """在内存 SQLite 种入 6 台设备共样式的 2D 孪生大屏。Args: session。"""
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(), name="2D样式测试", created_at=now, updated_at=now
    )
    dashboard = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="六炉工艺屏",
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
        width_px=1880,
        height_px=1000,
        z_index=1,
        config_json={"twin2d": _six_boiler_scene()},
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


async def test_align_six_boilers_header_rows_samples_and_node_override() -> (
    None
):
    """验证标题状态居中、多行列对齐、多工况文本核查与单机覆盖零污染。"""
    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_twin2d_dashboard(session)

        aligned = await twin2d_layout_service.align_twin2d_prims(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dAlignIn(
                node_id=node.id,
                scope="style",
                style_id="unit_card",
                groups=[
                    Twin2dAlignGroupIn(
                        group_id="header",
                        axis="vcenter",
                        prim_ids=["p_title", "p_status"],
                        anchor_prim_id="p_title",
                    ),
                    Twin2dAlignGroupIn(
                        group_id="metrics",
                        axis="table_columns",
                        table_rows=[
                            ["p_p_lbl", "p_p_val", "p_p_unit"],
                            ["p_f_lbl", "p_f_val", "p_f_unit"],
                        ],
                        column_aligns=["left", "right", "left"],
                        gap_px=8.0,
                        row_gap_px=10.0,
                    ),
                ],
                sample_texts={
                    "p_p_val": "-123456.789",
                    "p_f_val": "--",
                    "p_status": "报警",
                },
                expected_version=2,
            ),
            caller_id=uuid7(),
        )
        assert aligned.saved_version == 3
        assert len(aligned.affected_device_ids) == 6
        assert aligned.changed_count > 0

        prims = {
            item["id"]: item
            for item in node.config_json["twin2d"]["styles"][0]["prims"]
        }
        assert prims["p_status"]["at"]["top"] == 12.0
        assert prims["p_p_lbl"]["at"]["left"] == prims["p_f_lbl"]["at"]["left"]
        assert prims["p_p_val"]["at"]["left"] == prims["p_f_val"]["at"]["left"]
        assert (
            prims["p_p_unit"]["at"]["left"] == prims["p_f_unit"]["at"]["left"]
        )
        assert prims["p_p_lbl"]["at"]["top"] == prims["p_p_val"]["at"]["top"]
        assert prims["p_f_lbl"]["at"]["top"] == prims["p_f_unit"]["at"]["top"]

        checks = {item.prim_id: item for item in aligned.text_checks}
        assert checks["p_p_val"].is_overflow is True
        assert checks["p_f_val"].is_overflow is False
        assert checks["p_status"].is_overflow is False

        shared_top_before = prims["p_status"]["at"]["top"]
        override_out = await twin2d_layout_service.align_twin2d_prims(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dAlignIn(
                node_id=node.id,
                scope="node_override",
                entity_id="boiler_1",
                groups=[
                    Twin2dAlignGroupIn(
                        group_id="single_top",
                        axis="top",
                        prim_ids=["p_title", "p_status"],
                        anchor_prim_id="p_title",
                    )
                ],
                expected_version=3,
            ),
            caller_id=uuid7(),
        )
        assert override_out.saved_version == 4
        assert override_out.affected_device_ids == ["boiler_1"]
        assert (
            node.config_json["twin2d"]["styles"][0]["prims"][1]["at"]["top"]
            == shared_top_before
        )
        boiler_1 = node.config_json["twin2d"]["nodes"][0]
        boiler_2 = node.config_json["twin2d"]["nodes"][1]
        assert boiler_1["patch"]["p_status"]["at"]["top"] == 10.0
        assert "patch" not in boiler_2


async def test_manage_twin2d_styles_clone_export_import_and_conflicts() -> None:
    """验证 2D 样式复制、导出、重名与重 ID 冲突拦截及自动重命名/覆盖策略。"""
    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_twin2d_dashboard(session)

        exported = await twin2d_layout_service.manage_twin2d_styles(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dStyleManageIn(node_id=node.id, action="export"),
            caller_id=uuid7(),
        )
        assert exported.exported_bundle is not None
        assert len(exported.exported_bundle["styles"]) == 1

        cloned = await twin2d_layout_service.manage_twin2d_styles(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dStyleManageIn(
                node_id=node.id,
                action="clone",
                source_style_id="unit_card",
                new_style_id="unit_card_vip",
                new_style_name="重点监控锅炉卡",
                assign_to_entity_ids=["boiler_1"],
                expected_version=2,
            ),
            caller_id=uuid7(),
        )
        assert cloned.saved_version == 3
        assert cloned.reassigned_entity_ids == ["boiler_1"]
        assert (
            node.config_json["twin2d"]["nodes"][0]["styleId"] == "unit_card_vip"
        )
        assert node.config_json["twin2d"]["nodes"][1]["styleId"] == "unit_card"

        with pytest.raises(ValidationFailed) as exc_info:
            await twin2d_layout_service.manage_twin2d_styles(
                session,
                dashboard_id=dashboard.id,
                payload=Twin2dStyleManageIn(
                    node_id=node.id,
                    action="import",
                    styles=[
                        {
                            "id": "fresh_id",
                            "name": "通用锅炉卡",
                            "size": {"w": 160, "h": 110},
                            "prims": [],
                        }
                    ],
                    conflict_policy="error",
                    expected_version=3,
                ),
                caller_id=uuid7(),
            )
        assert exc_info.value.details[0].code == "name_conflict"

        renamed = await twin2d_layout_service.manage_twin2d_styles(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dStyleManageIn(
                node_id=node.id,
                action="import",
                styles=exported.exported_bundle["styles"],
                conflict_policy="rename",
                expected_version=3,
            ),
            caller_id=uuid7(),
        )
        assert renamed.saved_version == 4
        assert renamed.conflicts[0].resolution == "renamed"
        assert renamed.affected_style_ids == ["unit_card_2"]

        skipped = await twin2d_layout_service.manage_twin2d_styles(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dStyleManageIn(
                node_id=node.id,
                action="import",
                styles=exported.exported_bundle["styles"],
                conflict_policy="skip",
                expected_version=4,
            ),
            caller_id=uuid7(),
        )
        assert skipped.conflicts[0].resolution == "skipped"

        overwritten = await twin2d_layout_service.manage_twin2d_styles(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dStyleManageIn(
                node_id=node.id,
                action="import",
                styles=exported.exported_bundle["styles"],
                conflict_policy="overwrite",
                expected_version=4,
            ),
            caller_id=uuid7(),
        )
        assert overwritten.conflicts[0].resolution == "overwritten"
        assert overwritten.saved_version == 5


async def test_twin2d_align_axes_distribution_tolerance_and_errors() -> None:
    """覆盖其余对齐轴向、等距/固定间距分布、容差跳过与错误定位边界。"""
    async with dashboard_sqlite_session() as session:
        dashboard, node = await _seed_twin2d_dashboard(session)

        for axis in (
            "left",
            "right",
            "hcenter",
            "bottom",
            "distribute_x",
            "distribute_y",
        ):
            out = await twin2d_layout_service.align_twin2d_prims(
                session,
                dashboard_id=dashboard.id,
                payload=Twin2dAlignIn(
                    node_id=node.id,
                    scope="style",
                    style_id="unit_card",
                    groups=[
                        Twin2dAlignGroupIn(
                            group_id=f"g_{axis}",
                            axis=cast(Any, axis),
                            prim_ids=["p_p_lbl", "p_p_val", "p_p_unit"],
                        )
                    ],
                    dry_run=True,
                ),
                caller_id=uuid7(),
            )
            assert out.is_dry_run is True

        spaced = await twin2d_layout_service.align_twin2d_prims(
            session,
            dashboard_id=dashboard.id,
            payload=Twin2dAlignIn(
                node_id=node.id,
                scope="style",
                style_id="unit_card",
                groups=[
                    Twin2dAlignGroupIn(
                        group_id="g_gap",
                        axis="distribute_x",
                        prim_ids=["p_p_lbl", "p_p_val", "p_p_unit"],
                        anchor_prim_id="p_p_lbl",
                        gap_px=12.0,
                        tolerance_px=50.0,
                    )
                ],
                sample_texts={"p_p_lbl": "非常长且会重叠到数值列的标签"},
                dry_run=True,
            ),
            caller_id=uuid7(),
        )
        assert spaced.changed_count == 0
        assert spaced.text_checks[0].overlapping_prim_ids

        for bad_align in (
            Twin2dAlignIn(
                node_id=uuid7(),
                scope="style",
                style_id="unit_card",
                groups=[
                    Twin2dAlignGroupIn(
                        group_id="g1",
                        axis="left",
                        prim_ids=["p_title", "p_status"],
                    )
                ],
                dry_run=True,
            ),
            Twin2dAlignIn(
                node_id=node.id,
                scope="style",
                style_id="unknown_style",
                groups=[
                    Twin2dAlignGroupIn(
                        group_id="g1",
                        axis="left",
                        prim_ids=["p_title", "p_status"],
                    )
                ],
                dry_run=True,
            ),
            Twin2dAlignIn(
                node_id=node.id,
                scope="node_override",
                entity_id="unknown_entity",
                groups=[
                    Twin2dAlignGroupIn(
                        group_id="g1",
                        axis="left",
                        prim_ids=["p_title", "p_status"],
                    )
                ],
                dry_run=True,
            ),
            Twin2dAlignIn(
                node_id=node.id,
                scope="style",
                style_id="unit_card",
                groups=[
                    Twin2dAlignGroupIn(
                        group_id="g1",
                        axis="left",
                        prim_ids=["p_title", "missing_prim"],
                    )
                ],
                dry_run=True,
            ),
        ):
            with pytest.raises(ValidationFailed):
                await twin2d_layout_service.align_twin2d_prims(
                    session,
                    dashboard_id=dashboard.id,
                    payload=bad_align,
                    caller_id=uuid7(),
                )

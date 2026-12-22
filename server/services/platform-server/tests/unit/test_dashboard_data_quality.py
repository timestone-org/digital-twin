"""验证全屏数据质量与经变换、单位、精度格式化后的最终显示值对照（DT-12）。"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest

from lib.utils.ids import uuid7
from platform_server.apps.collect.schemas import HistoryPointOut
from platform_server.apps.collect.services import history_service
from platform_server.apps.collect.services.point_catalog import PointSpec
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.batch_bindings import DataQualityIn
from platform_server.apps.dashboard.services import data_quality_service
from platform_server.apps.dataset.services.record_read import LatestByCode
from unit.dashboard_sqlite import dashboard_sqlite_session

SOURCE_ID = "0198f0c0-2222-7222-8222-222222222222"  # 模拟采集源标识


async def _seed_quality_dashboard(
    session: Any,
) -> tuple[Dashboard, DashboardNode, DashboardNode]:
    """种入包含 2D 工艺节点与数据卡片的多来源绑定测试大屏。Args: session。"""
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(),
        name="能源监测",
        created_at=now,
        updated_at=now,
    )
    dashboard = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="质检对照屏",
        row_version=5,
        design_width=1920,
        design_height=1080,
        created_at=now,
        updated_at=now,
    )
    twin_node = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        client_key="twin-boilers",
        module_type="twin-2d-view",
        x_px=20,
        y_px=20,
        width_px=1200,
        height_px=700,
        z_index=1,
        config_json={
            "title": "锅炉图",
            "twin2d": {
                "version": 1,
                "styles": [
                    {
                        "id": "st_boiler",
                        "name": "锅炉",
                        "w": 160,
                        "h": 110,
                        "slots": [
                            {"key": "pressure", "label": "压力", "unit": "MPa"},
                            {"key": "flow", "label": "流量", "unit": "t/h"},
                            {"key": "temp", "label": "温度", "unit": "°C"},
                        ],
                        "prims": [
                            {
                                "id": "p_p",
                                "kind": "txt",
                                "src": {"kind": "slot", "slot": "pressure"},
                            },
                            {
                                "id": "p_f",
                                "kind": "txt",
                                "src": {"kind": "slot", "slot": "flow"},
                            },
                            {
                                "id": "p_t",
                                "kind": "txt",
                                "src": {"kind": "slot", "slot": "temp"},
                            },
                        ],
                    }
                ],
                "nodes": [
                    {
                        "id": "b1",
                        "name": "1#锅炉",
                        "styleId": "st_boiler",
                        "x": 100,
                        "y": 100,
                    }
                ],
                "edges": [],
            },
        },
        created_at=now,
        updated_at=now,
    )
    card_node = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        client_key="kpi-card",
        module_type="data-card",
        x_px=1260,
        y_px=20,
        width_px=580,
        height_px=400,
        z_index=2,
        config_json={
            "title": "关键指标",
            "cells": [
                {"label": "日产蒸汽", "unit": "t", "precision": 1},
                {"label": "负荷率", "unit": "%", "precision": 2},
                {"label": "运行班次"},
            ],
        },
        created_at=now,
        updated_at=now,
    )
    session.add(project)
    await session.flush()
    session.add(dashboard)
    await session.flush()
    session.add_all([twin_node, card_node])
    await session.flush()
    session.add_all(
        [
            DashboardBinding(
                id=uuid7(),
                node_id=twin_node.id,
                field_key="nodeValues[0].value",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:b1_p",
                transform_json={"scale": 0.1, "offset": 0.05, "round": 2},
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=twin_node.id,
                field_key="nodeValues[1].value",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:b1_f",
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=card_node.id,
                field_key="cells[0].value",
                source_kind="dataset",
                detail_json={"dataset_key": "ds:steam_daily:total"},
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=card_node.id,
                field_key="cells[1].value",
                source_kind="computed",
                compute_json={"op": "sum", "inputs": ["cells[0].value"]},
                transform_json={"scale": 0.5, "round": 2},
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=card_node.id,
                field_key="cells[2].value",
                source_kind="static",
                static_value_json="白班",
            ),
        ]
    )
    await session.flush()
    return dashboard, twin_node, card_node


async def test_data_quality_formats_raw_transformed_display_and_unbound(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证原始值、线性变换、单位精度、派生计算、模拟样本、坏质量与未绑定槽全覆盖。

    Args: monkeypatch。
    """
    now = datetime(2026, 12, 22, 12, 0, 0, tzinfo=UTC)
    stale_ts = now - timedelta(hours=2)

    async def fake_latest(
        _source: object, node_key: str
    ) -> HistoryPointOut | None:
        """按点位返回正常归档或坏质量归档样本。Args: _source, node_key。"""
        if node_key.endswith(":b1_p"):
            return HistoryPointOut(
                ts=now,
                value=12.34,
                quality="good",
                node_key=node_key,
            )
        if node_key.endswith(":b1_f"):
            return HistoryPointOut(
                ts=now,
                value=88.5,
                quality="bad",
                node_key=node_key,
            )
        return None

    monkeypatch.setattr(
        data_quality_service.history_service,
        "latest_record",
        AsyncMock(side_effect=fake_latest),
    )
    monkeypatch.setattr(
        data_quality_service,
        "read_point_specs",
        AsyncMock(
            return_value={
                f"{SOURCE_ID}:b1_p": PointSpec(
                    f"{SOURCE_ID}:b1_p",
                    uuid.UUID(SOURCE_ID),
                    "b1_p",
                    "压力",
                    "float",
                    "MPa",
                    True,
                ),
            }
        ),
    )
    monkeypatch.setattr(
        data_quality_service.record_read,
        "read_latest_by_code",
        AsyncMock(
            return_value=LatestByCode(
                table_id=uuid7(),
                ts=stale_ts,
                values={"total": 120.44},
                computed={},
                column_keys=frozenset({"total"}),
                collect_mode="aggregate",
                collect_interval_ms=60_000,
                is_enabled=True,
            )
        ),
    )

    async with dashboard_sqlite_session() as session:
        dashboard, twin_node, _ = await _seed_quality_dashboard(session)
        report = await data_quality_service.inspect_data_quality(
            session,
            dashboard_id=dashboard.id,
            payload=DataQualityIn(
                include_unbound=True,
                now_ms=int(now.timestamp() * 1000),
            ),
            history_source=cast(history_service.HistorySource, object()),
            permissions=frozenset(
                {"dashboard:edit", "collect:view", "dataset:view"}
            ),
        )
        assert report.row_version == 5
        by_key = {(item.node_id, item.field_key): item for item in report.items}

        pressure = by_key[(twin_node.id, "nodeValues[0].value")]
        assert pressure.state == "ok"
        assert pressure.is_realtime is False
        assert pressure.sample_source == "latest_archive"
        assert pressure.raw_value == 12.34
        assert pressure.transformed_value == 1.28
        assert pressure.display_text == "1.28 MPa"

        flow = by_key[(twin_node.id, "nodeValues[1].value")]
        assert flow.state == "bad_quality"
        assert flow.quality == "bad"
        assert flow.display_text == "88.5 t/h"

        temp_unbound = by_key[(twin_node.id, "nodeValues[2].value")]
        assert temp_unbound.state == "unbound"
        assert temp_unbound.unit == "°C"
        assert temp_unbound.display_text is None

        assert report.summary.ok == 1
        assert report.summary.bad_quality == 1
        assert report.summary.stale == 1
        assert report.summary.computed == 1
        assert report.summary.static == 1
        assert report.summary.unbound == 2
        assert (twin_node.id, "nodeStatus[0].status") in by_key

        simulated = await data_quality_service.inspect_data_quality(
            session,
            dashboard_id=dashboard.id,
            payload=DataQualityIn(
                node_id=twin_node.id,
                entity_id="b1",
                sample_values={f"{SOURCE_ID}:b1_p": 20.0},
            ),
            history_source=cast(history_service.HistorySource, object()),
            permissions=frozenset({"dashboard:edit"}),
        )
        sim_by_key = {item.field_key: item for item in simulated.items}
        assert sim_by_key["nodeValues[0].value"].state == "simulated"
        assert sim_by_key["nodeValues[0].value"].display_text == "2.05 MPa"
        assert sim_by_key["nodeValues[1].value"].state == "permission_denied"
        assert sim_by_key["nodeValues[1].value"].raw_value is None
        assert sim_by_key["nodeValues[1].value"].display_text is None


async def test_data_quality_enforces_permission_isolation_and_null_preservation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证缺少采集/台账权限时不泄露读数，且无样本不静默置零。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        data_quality_service.history_service,
        "latest_record",
        AsyncMock(return_value=None),
    )
    monkeypatch.setattr(
        data_quality_service.record_read,
        "read_latest_by_code",
        AsyncMock(return_value=None),
    )

    async with dashboard_sqlite_session() as session:
        dashboard, _, _ = await _seed_quality_dashboard(session)

        denied = await data_quality_service.inspect_data_quality(
            session,
            dashboard_id=dashboard.id,
            payload=DataQualityIn(),
            history_source=cast(history_service.HistorySource, object()),
            permissions=frozenset({"dashboard:edit"}),
        )
        assert denied.summary.permission_denied == 3
        for item in denied.items:
            if item.state == "permission_denied":
                assert item.raw_value is None
                assert item.transformed_value is None
                assert item.display_text is None

        missing = await data_quality_service.inspect_data_quality(
            session,
            dashboard_id=dashboard.id,
            payload=DataQualityIn(),
            history_source=None,
            permissions=frozenset(
                {"dashboard:edit", "collect:view", "dataset:view"}
            ),
        )
        for item in missing.items:
            if item.state in {"no_sample", "invalid_source"}:
                assert item.raw_value is None
                assert item.display_text is None


async def test_data_quality_computed_ops_archive_and_simulated_dataset() -> (
    None
):
    """覆盖派生运算全部算子、布尔/字符串格式化、归档空来源与台账模拟样本。"""
    assert data_quality_service.format_display_text(True, None, None) == "true"
    assert data_quality_service.format_display_text(5.0, "MPa", None) == "5 MPa"
    assert data_quality_service.apply_binding_transform(
        "12.5", {"scale": 2}
    ) == (
        25.0,
        None,
    )
    assert data_quality_service.apply_binding_transform(
        "bad", {"round": 2}
    ) == (
        "bad",
        2,
    )
    async with dashboard_sqlite_session() as session:
        dashboard, _, card_node = await _seed_quality_dashboard(session)
        session.add_all(
            [
                DashboardBinding(
                    id=uuid7(),
                    node_id=card_node.id,
                    field_key="extra_avg",
                    source_kind="computed",
                    compute_json={
                        "op": "avg",
                        "inputs": ["cells[0].value", "cells[1].value"],
                    },
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=card_node.id,
                    field_key="extra_diff",
                    source_kind="computed",
                    compute_json={
                        "op": "diff",
                        "inputs": ["cells[0].value", "cells[1].value"],
                    },
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=card_node.id,
                    field_key="extra_ratio",
                    source_kind="computed",
                    compute_json={
                        "op": "ratio",
                        "inputs": ["cells[0].value", "cells[1].value"],
                    },
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=card_node.id,
                    field_key="extra_archive",
                    source_kind="archive",
                    detail_json={},
                ),
            ]
        )
        await session.flush()

        report = await data_quality_service.inspect_data_quality(
            session,
            dashboard_id=dashboard.id,
            payload=DataQualityIn(
                node_id=card_node.id,
                sample_values={"ds:steam_daily:total": 80.0},
            ),
            history_source=None,
            permissions=frozenset(
                {"dashboard:edit", "collect:view", "dataset:view"}
            ),
        )
        by_key = {item.field_key: item for item in report.items}
        assert by_key["cells[0].value"].state == "simulated"
        assert by_key["extra_avg"].transformed_value == 60.0
        assert by_key["extra_diff"].transformed_value == 40.0
        assert by_key["extra_ratio"].transformed_value == 2.0
        assert by_key["extra_archive"].state == "invalid_source"

"""验证大屏批量绑点稳定身份匹配、冲突预览与整批原子提交（DT-06）。"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock

import pytest

from lib.errors import ValidationFailed
from lib.utils.ids import uuid7
from platform_server.apps.collect.services.point_catalog import PointSpec
from platform_server.apps.dashboard.errors import VersionConflict
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.batch_bindings import (
    BatchBindingApplyIn,
    BatchBindingPlanIn,
    BatchBindingTargetIn,
    BindingCandidateIn,
    CopyBindingsIn,
)
from platform_server.apps.dashboard.services import (
    batch_binding_planner,
    batch_binding_service,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.state import load_state
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
)
from platform_server.apps.dataset.services.record_read import LatestByCode
from unit.dashboard_sqlite import dashboard_sqlite_session

SOURCE_ID = "0198f0c0-1111-7111-8111-111111111111"  # 模拟数据源标识


class _StubPointCatalog:
    """内存模拟点位存在性目录。"""

    def __init__(self, keys: set[str]) -> None:
        """初始化已知采集点位集合。Args: keys。"""
        self._keys = frozenset(keys)

    async def known_node_keys(self, keys: frozenset[str]) -> frozenset[str]:
        """返回请求集合中存在的采集点位键。Args: keys。"""
        return keys & self._keys


class _StubAssetCatalog:
    """内存模拟素材存在性目录。"""

    async def known_asset_ids(
        self, ids: frozenset[uuid.UUID]
    ) -> frozenset[uuid.UUID]:
        """默认放行全部素材标识。Args: ids。"""
        return ids


class _StubModelEffectCatalog:
    """内存模拟三维特效目录。"""

    async def known_effect_ids(
        self, pairs: frozenset[tuple[uuid.UUID, uuid.UUID]]
    ) -> frozenset[tuple[uuid.UUID, uuid.UUID]]:
        """默认放行全部模型特效对。Args: pairs。"""
        return pairs


def _boiler_scene(count: int = 6) -> dict[str, Any]:
    """构造包含多台锅炉节点与压力/流量槽位的 2D 孪生配置。Args: count。"""
    return {
        "version": 1,
        "styles": [
            {
                "id": "boiler_style",
                "name": "锅炉",
                "w": 160,
                "h": 110,
                "slots": [
                    {"key": "pressure", "label": "压力", "unit": "MPa"},
                    {"key": "flow", "label": "流量", "unit": "t/h"},
                ],
                "prims": [
                    {
                        "id": "p_pressure",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "pressure"},
                    },
                    {
                        "id": "p_flow",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "flow"},
                    },
                ],
            }
        ],
        "nodes": [
            {
                "id": f"boiler_{index}",
                "name": f"{index}号锅炉",
                "styleId": "boiler_style",
                "x": 100 + index * 200,
                "y": 100,
            }
            for index in range(1, count + 1)
        ],
        "edges": [],
    }


async def _seed_boiler_dashboard(
    session: Any,
    *,
    should_add_second_node: bool = False,
) -> tuple[Dashboard, DashboardNode, DashboardNode | None]:
    """在内存 SQLite 中种入含 6 台锅炉的 2D 孪生大屏。

    Args: session, should_add_second_node。
    """
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(),
        name="锅炉车间",
        created_at=now,
        updated_at=now,
    )
    dashboard = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="六台锅炉工艺屏",
        row_version=3,
        design_width=1920,
        design_height=1080,
        created_at=now,
        updated_at=now,
    )
    node = DashboardNode(
        id=uuid7(),
        dashboard_id=dashboard.id,
        client_key="twin-main",
        module_type="twin-2d-view",
        x_px=40,
        y_px=60,
        width_px=1800,
        height_px=960,
        z_index=1,
        config_json={"title": "主工艺图", "twin2d": _boiler_scene(6)},
        created_at=now,
        updated_at=now,
    )
    second_node: DashboardNode | None = None
    session.add(project)
    await session.flush()
    session.add(dashboard)
    await session.flush()
    session.add(node)
    if should_add_second_node:
        second_node = DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            client_key="twin-mirror",
            module_type="twin-2d-view",
            x_px=40,
            y_px=60,
            width_px=1800,
            height_px=960,
            z_index=2,
            config_json={"title": "镜像工艺图", "twin2d": _boiler_scene(2)},
            created_at=now,
            updated_at=now,
        )
        session.add(second_node)
    await session.flush()
    return dashboard, node, second_node


def _context(known_points: set[str]) -> ValidationContext:
    """构建带内存点位目录的校验上下文。Args: known_points。"""
    return ValidationContext(
        catalog=load_module_catalog(),
        points=_StubPointCatalog(known_points),
    )


async def test_batch_bindings_six_boilers_plan_and_atomic_apply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 6 台锅炉 12 槽位按稳定实体身份匹配、预览并原子提交与回读。

    Args: monkeypatch。
    """
    keys = {
        f"{SOURCE_ID}:b{boiler_index}_{slot}"
        for boiler_index in range(1, 7)
        for slot in ("pressure", "flow")
    }
    specs = {
        key: PointSpec(
            node_key=key,
            source_id=uuid.UUID(SOURCE_ID),
            code=key.split(":")[1],
            name=key,
            data_type="float",
            unit="MPa" if "pressure" in key else "t/h",
            archive_enabled=True,
        )
        for key in keys
    }
    monkeypatch.setattr(
        batch_binding_service,
        "read_point_specs",
        AsyncMock(return_value=specs),
    )

    async with dashboard_sqlite_session() as session:
        dashboard, node, _ = await _seed_boiler_dashboard(session)
        candidates = [
            BindingCandidateIn(
                node_key=f"{SOURCE_ID}:b{boiler_index}_{slot}",
                entity_id=f"boiler_{boiler_index}",
                entity_slot=slot,
                data_type="float32",
            )
            for boiler_index in range(1, 7)
            for slot in ("pressure", "flow")
        ]
        items = [
            BatchBindingTargetIn(
                node_id=node.id,
                entity_id=f"boiler_{boiler_index}",
                entity_slot=slot,
                source_kind="opcua",
            )
            for boiler_index in range(1, 7)
            for slot in ("pressure", "flow")
        ]

        plan = await batch_binding_service.plan_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=BatchBindingPlanIn(items=items, candidates=candidates),
            context=_context(keys),
        )
        assert plan.is_applicable is True
        assert plan.ready_count == 12
        assert plan.conflict_count == 0
        assert plan.error_count == 0
        assert all(row.action == "create" for row in plan.rows)

        applied = await batch_binding_service.apply_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=BatchBindingApplyIn(
                expected_version=3,
                items=items,
                candidates=candidates,
            ),
            context=_context(keys),
            caller_id=uuid7(),
        )
        assert applied.saved_version == 4
        assert applied.created_count == 12
        assert applied.updated_count == 0

        state = await load_state(session, dashboard.id)
        assert len(state.bindings) == 12
        bound_by_key = {b.field_key: b.node_key for b in state.bindings}
        assert bound_by_key["nodeValues[0].value"] == (
            f"{SOURCE_ID}:b1_pressure"
        )
        assert bound_by_key["nodeValues[11].value"] == f"{SOURCE_ID}:b6_flow"


async def test_batch_bindings_detects_all_conflict_and_error_statuses(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 7 类状态分类精确识别冲突、歧义、缺失、类型不匹配、重复槽与非法目标。

    Args: monkeypatch。
    """
    existing_key = f"{SOURCE_ID}:old_p"
    str_key = f"{SOURCE_ID}:str_tag"
    dup_key_a = f"{SOURCE_ID}:dup_a"
    dup_key_b = f"{SOURCE_ID}:dup_b"
    ok_key = f"{SOURCE_ID}:ok_flow"
    known = {existing_key, str_key, dup_key_a, dup_key_b, ok_key}
    specs = {
        existing_key: PointSpec(
            existing_key,
            uuid.UUID(SOURCE_ID),
            "old_p",
            "old",
            "float",
            "MPa",
            True,
        ),
        str_key: PointSpec(
            str_key,
            uuid.UUID(SOURCE_ID),
            "str_tag",
            "mode",
            "string",
            "",
            True,
        ),
        dup_key_a: PointSpec(
            dup_key_a,
            uuid.UUID(SOURCE_ID),
            "dup_a",
            "a",
            "float",
            "MPa",
            True,
        ),
        dup_key_b: PointSpec(
            dup_key_b,
            uuid.UUID(SOURCE_ID),
            "dup_b",
            "b",
            "float",
            "MPa",
            True,
        ),
        ok_key: PointSpec(
            ok_key,
            uuid.UUID(SOURCE_ID),
            "ok_flow",
            "flow",
            "float",
            "t/h",
            True,
        ),
    }
    monkeypatch.setattr(
        batch_binding_service,
        "read_point_specs",
        AsyncMock(return_value=specs),
    )

    async with dashboard_sqlite_session() as session:
        dashboard, node, _ = await _seed_boiler_dashboard(session)
        session.add(
            DashboardBinding(
                id=uuid7(),
                node_id=node.id,
                field_key="nodeValues[0].value",
                source_kind="opcua",
                node_key=existing_key,
            )
        )
        await session.flush()

        candidates = [
            BindingCandidateIn(
                node_key=dup_key_a,
                entity_id="boiler_2",
                entity_slot="pressure",
            ),
            BindingCandidateIn(
                node_key=dup_key_b,
                entity_id="boiler_2",
                entity_slot="pressure",
            ),
        ]
        items = [
            BatchBindingTargetIn(
                node_id=node.id,
                entity_id="boiler_1",
                entity_slot="pressure",
                node_key=ok_key,
            ),
            BatchBindingTargetIn(
                node_id=node.id,
                entity_id="boiler_2",
                entity_slot="pressure",
            ),
            BatchBindingTargetIn(
                node_id=node.id,
                entity_id="boiler_3",
                entity_slot="pressure",
            ),
            BatchBindingTargetIn(
                node_id=node.id,
                entity_id="boiler_4",
                entity_slot="pressure",
                node_key=str_key,
            ),
            BatchBindingTargetIn(
                node_id=node.id,
                field_key="nodeValues[9].value",
                node_key=ok_key,
            ),
            BatchBindingTargetIn(
                node_id=node.id,
                field_key="nodeValues[9].value",
                node_key=ok_key,
            ),
            BatchBindingTargetIn(
                node_id=uuid7(),
                field_key="value",
                node_key=ok_key,
            ),
            BatchBindingTargetIn(
                node_id=node.id,
                entity_id="nonexistent_boiler",
                entity_slot="pressure",
                node_key=ok_key,
            ),
            BatchBindingTargetIn(
                node_id=node.id,
                field_key="nodeValues[11].value",
                node_key=f"{SOURCE_ID}:ghost_point",
            ),
        ]

        plan = await batch_binding_service.plan_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=BatchBindingPlanIn(items=items, candidates=candidates),
            context=_context(known),
        )
        statuses = [row.status for row in plan.rows]
        assert statuses == [
            "conflict_existing",
            "ambiguous_candidates",
            "missing_candidate",
            "type_mismatch",
            "duplicate_target",
            "duplicate_target",
            "invalid_target",
            "invalid_target",
            "missing_candidate",
        ]
        assert plan.is_applicable is False
        assert plan.conflict_count == 1
        assert plan.error_count == 8

        with pytest.raises(ValidationFailed) as exc_info:
            await batch_binding_service.apply_batch_bindings(
                session,
                dashboard_id=dashboard.id,
                payload=BatchBindingApplyIn(
                    expected_version=3,
                    items=items,
                    candidates=candidates,
                ),
                context=_context(known),
                caller_id=uuid7(),
            )
        assert len(exc_info.value.details) == 9
        state = await load_state(session, dashboard.id)
        assert len(state.bindings) == 1
        assert state.bindings[0].node_key == existing_key


async def test_batch_bindings_copy_skip_overwrite_dataset_and_version_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证跨节点按稳定身份复制、skip_existing、overwrite、台账校验与版本冲突。

    Args: monkeypatch。
    """
    point_a = f"{SOURCE_ID}:b1_p"
    point_b = f"{SOURCE_ID}:b2_p"
    known = {point_a, point_b}
    monkeypatch.setattr(
        batch_binding_service,
        "read_point_specs",
        AsyncMock(return_value={}),
    )
    monkeypatch.setattr(
        batch_binding_planner.record_read,
        "read_latest_by_code",
        AsyncMock(
            side_effect=lambda _s, *, code: (
                LatestByCode(
                    table_id=uuid7(),
                    ts=datetime.now(UTC),
                    values={"steam": 12.5},
                    computed={},
                    column_keys=frozenset({"steam"}),
                    collect_mode="manual",
                    collect_interval_ms=60_000,
                    is_enabled=True,
                )
                if code == "boiler_daily"
                else None
            )
        ),
    )

    async with dashboard_sqlite_session() as session:
        dashboard, src_node, dst_node = await _seed_boiler_dashboard(
            session, should_add_second_node=True
        )
        assert dst_node is not None
        session.add_all(
            [
                DashboardBinding(
                    id=uuid7(),
                    node_id=src_node.id,
                    field_key="nodeValues[0].value",
                    source_kind="opcua",
                    node_key=point_a,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=src_node.id,
                    field_key="nodeValues[2].value",
                    source_kind="opcua",
                    node_key=point_b,
                ),
                DashboardBinding(
                    id=uuid7(),
                    node_id=dst_node.id,
                    field_key="nodeValues[0].value",
                    source_kind="opcua",
                    node_key=point_b,
                ),
            ]
        )
        await session.flush()

        with pytest.raises(VersionConflict):
            await batch_binding_service.apply_batch_bindings(
                session,
                dashboard_id=dashboard.id,
                payload=BatchBindingApplyIn(
                    expected_version=99,
                    copy_from=CopyBindingsIn(
                        from_node_id=src_node.id, to_node_id=dst_node.id
                    ),
                ),
                context=_context(known),
                caller_id=uuid7(),
            )

        skip_plan = await batch_binding_service.plan_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=BatchBindingPlanIn(
                copy_from=CopyBindingsIn(
                    from_node_id=src_node.id, to_node_id=dst_node.id
                ),
                skip_existing=True,
            ),
            context=_context(known),
        )
        assert skip_plan.is_applicable is True
        assert {r.action for r in skip_plan.rows} == {"skip", "create"}

        applied = await batch_binding_service.apply_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=BatchBindingApplyIn(
                expected_version=3,
                copy_from=CopyBindingsIn(
                    from_node_id=src_node.id, to_node_id=dst_node.id
                ),
                overwrite=True,
                items=[
                    BatchBindingTargetIn(
                        node_id=dst_node.id,
                        field_key="nodeValues[1].value",
                        source_kind="dataset",
                        dataset_key="ds:boiler_daily:steam",
                    )
                ],
            ),
            context=_context(known),
            caller_id=uuid7(),
        )
        assert applied.saved_version == 4
        assert applied.created_count == 2
        assert applied.updated_count == 1

        bad_ds = await batch_binding_service.plan_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=BatchBindingPlanIn(
                items=[
                    BatchBindingTargetIn(
                        node_id=dst_node.id,
                        field_key="nodeValues[3].value",
                        source_kind="dataset",
                        dataset_key="ds:missing_tbl:col",
                    )
                ],
                copy_from=CopyBindingsIn(
                    from_node_id=uuid7(), to_node_id=dst_node.id
                ),
            ),
            context=_context(known),
        )
        assert bad_ds.is_applicable is False
        assert [row.status for row in bad_ds.rows] == [
            "invalid_target",
            "missing_candidate",
        ]

        field_copy = await batch_binding_service.plan_batch_bindings(
            session,
            dashboard_id=dashboard.id,
            payload=BatchBindingPlanIn(
                copy_from=CopyBindingsIn(
                    from_node_id=src_node.id,
                    to_node_id=dst_node.id,
                    match_by="field_key",
                ),
                overwrite=True,
                items=[
                    BatchBindingTargetIn(
                        node_id=dst_node.id,
                        field_key="custom_bool",
                        source_kind="opcua",
                        node_key=point_a,
                        expected_value_type="boolean",
                    ),
                    BatchBindingTargetIn(
                        node_id=dst_node.id,
                        field_key="custom_static",
                        source_kind="static",
                        static_value_json="ok",
                    ),
                ],
            ),
            context=_context(known),
        )
        assert any(row.field_key == "custom_static" for row in field_copy.rows)

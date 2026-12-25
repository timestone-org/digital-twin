"""验证常规模块配置行增删按声明绑定槽迁移常规及派生输入引用。"""

from __future__ import annotations

from datetime import UTC, datetime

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
    MutateConfigRowsIn,
)
from platform_server.apps.dashboard.services import (
    binding_rules,
    config_row_service,
)
from platform_server.apps.dashboard.services.drafts import binding_draft_of
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.state import load_state
from unit.dashboard_sqlite import dashboard_sqlite_session

SOURCE_ID = "0198f0c0-3333-7333-8333-333333333333"  # 模拟点位源标识


async def test_mutate_config_rows_remaps_declared_slots_and_computed() -> None:
    """验证数据卡片与表格行增删命中声明绑定槽并同步迁移派生输入引用。"""
    catalog = load_module_catalog()
    now = datetime.now(UTC)
    async with dashboard_sqlite_session() as session:
        project = DashboardProject(
            id=uuid7(), name="槽位映射项目", created_at=now, updated_at=now
        )
        dashboard = Dashboard(
            id=uuid7(),
            project_id=project.id,
            name="槽位映射大屏",
            row_version=1,
            created_at=now,
            updated_at=now,
        )
        card = DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            client_key="kpi_card",
            module_type="data-card",
            x_px=0,
            y_px=0,
            width_px=300,
            height_px=200,
            z_index=1,
            config_json={
                "cells": [
                    {"label": "项0"},
                    {"label": "项1"},
                    {"label": "项2"},
                ],
                "rules": [{"op": "gt", "value": 10}],
            },
            created_at=now,
            updated_at=now,
        )
        table_node = DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            client_key="kpi_table",
            module_type="data-table",
            x_px=320,
            y_px=0,
            width_px=400,
            height_px=240,
            z_index=2,
            config_json={
                "columns": [
                    {"key": "c1", "label": "列1"},
                    {"key": "c2", "label": "列2"},
                ],
                "rows": [{"name": "行0"}, {"name": "行1"}],
            },
            created_at=now,
            updated_at=now,
        )
        session.add(project)
        await session.flush()
        session.add(dashboard)
        await session.flush()
        session.add_all([card, table_node])
        await session.flush()
        bindings = [
            DashboardBinding(
                id=uuid7(),
                node_id=card.id,
                field_key="cellValues[0].value",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:p_a",
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=card.id,
                field_key="cellValues[1].value",
                source_kind="computed",
                compute_json={"op": "sum", "inputs": ["cellValues[2].value"]},
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=card.id,
                field_key="cellValues[2].value",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:p_c",
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=card.id,
                field_key="cellValues[2].aux",
                source_kind="static",
                static_value_json="正常",
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=table_node.id,
                field_key="cellValues[0].c1",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:t0",
            ),
            DashboardBinding(
                id=uuid7(),
                node_id=table_node.id,
                field_key="cellValues[1].c2",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:t1",
            ),
        ]
        session.add_all(bindings)
        await session.flush()
        issues = binding_rules.check_field_keys(
            [binding_draft_of(item, field_path="b") for item in bindings],
            module_types={card.id: "data-card", table_node.id: "data-table"},
            catalog=catalog,
        )
        assert issues == []

        dry = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=card.id,
                field_key="cells",
                action="remove",
                remove_index=0,
                dry_run=True,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert dry.is_requires_confirmation is True
        impacts = {
            (item.field_key, item.impact, item.new_field_key)
            for item in dry.affected_bindings
        }
        assert ("cellValues[0].value", "dropped", None) in impacts
        assert (
            "cellValues[1].value",
            "reindexed",
            "cellValues[0].value",
        ) in impacts
        assert (
            "cellValues[2].value",
            "reindexed",
            "cellValues[1].value",
        ) in impacts
        assert (
            "cellValues[2].aux",
            "reindexed",
            "cellValues[1].aux",
        ) in impacts

        with pytest.raises(ValidationFailed) as exc_info:
            await config_row_service.mutate_config_rows(
                session,
                dashboard_id=dashboard.id,
                payload=MutateConfigRowsIn(
                    node_id=card.id,
                    field_key="cells",
                    action="remove",
                    remove_index=0,
                    expected_version=1,
                ),
                catalog=catalog,
                caller_id=uuid7(),
            )
        assert exc_info.value.details[0].code == (
            "binding_impact_confirmation_required"
        )
        assert exc_info.value.details[0].field == "cellValues[0].value"

        committed = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=card.id,
                field_key="cells",
                action="remove",
                remove_index=0,
                confirm_binding_impact=True,
                expected_version=1,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert committed.saved_version == 2
        state_after_rm = await load_state(session, dashboard.id)
        by_key = {
            item.field_key: item for item in state_after_rm.bindings_of(card.id)
        }
        assert set(by_key) == {
            "cellValues[0].value",
            "cellValues[1].value",
            "cellValues[1].aux",
        }
        assert by_key["cellValues[1].value"].node_key == f"{SOURCE_ID}:p_c"
        assert by_key["cellValues[1].aux"].static_value_json == "正常"
        assert by_key["cellValues[0].value"].compute_json == {
            "op": "sum",
            "inputs": ["cellValues[1].value"],
        }

        inserted = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=card.id,
                field_key="cells",
                action="add",
                insert_index=0,
                values={"label": "前置项"},
                expected_version=2,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert inserted.saved_version == 3
        state_after_add = await load_state(session, dashboard.id)
        shifted = {
            item.field_key: item
            for item in state_after_add.bindings_of(card.id)
        }
        assert set(shifted) == {
            "cellValues[1].value",
            "cellValues[2].value",
            "cellValues[2].aux",
        }
        assert shifted["cellValues[1].value"].compute_json == {
            "op": "sum",
            "inputs": ["cellValues[2].value"],
        }

        non_bound_rules = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=card.id,
                field_key="rules",
                action="remove",
                remove_index=0,
                dry_run=True,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert non_bound_rules.affected_bindings == []

        non_bound_cols = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=table_node.id,
                field_key="columns",
                action="remove",
                remove_index=0,
                dry_run=True,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert non_bound_cols.affected_bindings == []

        table_rm = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=table_node.id,
                field_key="rows",
                action="remove",
                remove_index=0,
                confirm_binding_impact=True,
                expected_version=3,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert table_rm.saved_version == 4
        table_state = await load_state(session, dashboard.id)
        table_bindings = table_state.bindings_of(table_node.id)
        assert [b.field_key for b in table_bindings] == ["cellValues[0].c2"]
        assert table_bindings[0].node_key == f"{SOURCE_ID}:t1"


async def test_mutate_config_rows_guards_surviving_computed_dropped_input() -> (
    None
):
    """验证保留派生绑定引用被删行时触发确认守卫，未受影响输入保持不变。"""
    catalog = load_module_catalog()
    now = datetime.now(UTC)
    async with dashboard_sqlite_session() as session:
        project = DashboardProject(
            id=uuid7(), name="派生守卫项目", created_at=now, updated_at=now
        )
        dashboard = Dashboard(
            id=uuid7(),
            project_id=project.id,
            name="派生守卫大屏",
            row_version=1,
            created_at=now,
            updated_at=now,
        )
        card = DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            client_key="guard_card",
            module_type="data-card",
            x_px=0,
            y_px=0,
            width_px=300,
            height_px=200,
            z_index=1,
            config_json={
                "cells": [
                    {"label": "项0"},
                    {"label": "项1"},
                    {"label": "项2"},
                ]
            },
            created_at=now,
            updated_at=now,
        )
        session.add(project)
        await session.flush()
        session.add(dashboard)
        await session.flush()
        session.add(card)
        await session.flush()
        session.add(
            DashboardBinding(
                id=uuid7(),
                node_id=card.id,
                field_key="cellValues[1].value",
                source_kind="computed",
                compute_json={"op": "sum", "inputs": ["cellValues[0].value"]},
            )
        )
        await session.flush()

        untouched = await config_row_service.mutate_config_rows(
            session,
            dashboard_id=dashboard.id,
            payload=MutateConfigRowsIn(
                node_id=card.id,
                field_key="cells",
                action="remove",
                remove_index=2,
                dry_run=True,
            ),
            catalog=catalog,
            caller_id=uuid7(),
        )
        assert untouched.is_requires_confirmation is False
        assert untouched.affected_bindings == []

        with pytest.raises(ValidationFailed) as exc_info:
            await config_row_service.mutate_config_rows(
                session,
                dashboard_id=dashboard.id,
                payload=MutateConfigRowsIn(
                    node_id=card.id,
                    field_key="cells",
                    action="remove",
                    remove_index=0,
                    expected_version=1,
                ),
                catalog=catalog,
                caller_id=uuid7(),
            )
        assert exc_info.value.details[0].code == (
            "binding_impact_confirmation_required"
        )
        assert exc_info.value.details[0].field == (
            "cellValues[1].value.compute_json.inputs"
        )

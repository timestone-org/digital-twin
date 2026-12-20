"""验证采集死区有限性校验、INT4 入参边界与报表版本自增更新。"""

from __future__ import annotations

import uuid
from typing import Any
from unittest.mock import MagicMock

import pytest
from pydantic import BaseModel, ValidationError
from sqlalchemy.dialects import postgresql

from platform_server.apps.collect.schemas.point import (
    PointItemIn,
    PointUpdateIn,
)
from platform_server.apps.collect.schemas.point_import import PointImportItemIn
from platform_server.apps.collect.schemas.source import (
    SourceCreateIn,
    SourceUpdateIn,
)
from platform_server.apps.dashboard.schemas.dashboard import (
    DashboardUpdateIn,
    ReplaceLayoutIn,
)
from platform_server.apps.dashboard.schemas.node import (
    NodeCreateIn,
    NodeUpdateIn,
)
from platform_server.apps.dashboard.schemas.node_edits import (
    EditBatch,
    Geometry,
)
from platform_server.apps.dashboard.schemas.transfer import (
    DashboardExportIn,
    ExportNodeIn,
)
from platform_server.apps.dataset.schemas.column import (
    ColumnCreateIn,
    ColumnUpdateIn,
)
from platform_server.apps.report.crud import schedules as schedule_crud
from platform_server.apps.report.crud import templates as template_crud
from platform_server.apps.report.schemas.jobs import ScheduleUpdateIn
from platform_server.apps.report.schemas.template import TemplateUpdateIn

INT4_OVER = 2**31  # 超出 INT4 上界的测试值
INT4_UNDER = -(2**31) - 1  # 低于 INT4 下界的测试值
INT4_MAX = 2**31 - 1  # INT4 最大合法值


@pytest.mark.parametrize(
    "raw_deadband",
    ['"Infinity"', '"inf"', '"-Infinity"', '"NaN"', "1e309"],
)
def test_bug096_collect_deadband_rejects_non_finite_floats(
    raw_deadband: str,
) -> None:
    """验证采集死区入参拒绝非有限浮点值。Args: raw_deadband。"""
    item_json = (
        f'{{"code":"P1","name":"T","address":"a","deadband":{raw_deadband}}}'
    )
    update_json = f'{{"deadband":{raw_deadband}}}'
    import_json = f'{{"code":"P1","deadband":{raw_deadband}}}'

    with pytest.raises(ValidationError):
        PointItemIn.model_validate_json(item_json)
    with pytest.raises(ValidationError):
        PointUpdateIn.model_validate_json(update_json)
    with pytest.raises(ValidationError):
        PointImportItemIn.model_validate_json(import_json)


@pytest.mark.parametrize(
    ("model", "payload"),
    [
        (
            SourceCreateIn,
            {
                "name": "S1",
                "code": "s1",
                "protocol": "opcua",
                "endpoint": "opc.tcp://127.0.0.1:4840",
                "poll_interval_ms": INT4_OVER,
            },
        ),
        (SourceUpdateIn, {"poll_interval_ms": INT4_OVER}),
        (
            PointItemIn,
            {
                "code": "P1",
                "name": "T",
                "address": "a",
                "sampling_interval_ms": INT4_OVER,
            },
        ),
        (
            PointItemIn,
            {
                "code": "P1",
                "name": "T",
                "address": "a",
                "archive_max_interval_ms": INT4_OVER,
            },
        ),
        (
            PointItemIn,
            {
                "code": "P1",
                "name": "T",
                "address": "a",
                "archive_retention_days": INT4_OVER,
            },
        ),
        (PointUpdateIn, {"sampling_interval_ms": INT4_OVER}),
        (PointUpdateIn, {"archive_max_interval_ms": INT4_OVER}),
        (PointUpdateIn, {"archive_retention_days": INT4_OVER}),
        (
            NodeCreateIn,
            {
                "module_type": "text-block",
                "x": 0,
                "y": 0,
                "w": 100,
                "h": 50,
                "z_index": INT4_OVER,
            },
        ),
        (
            NodeCreateIn,
            {
                "module_type": "text-block",
                "x": 0,
                "y": 0,
                "w": 100,
                "h": 50,
                "z_index": INT4_UNDER,
            },
        ),
        (NodeUpdateIn, {"z_index": INT4_OVER}),
        (Geometry, {"z_index": INT4_OVER}),
        (
            ExportNodeIn,
            {
                "module_type": "text-block",
                "x": 0,
                "y": 0,
                "w": 100,
                "h": 50,
                "z_index": INT4_OVER,
            },
        ),
        (
            ExportNodeIn,
            {
                "module_type": "text-block",
                "x": 0,
                "y": 0,
                "w": 100,
                "h": 50,
                "z_index": INT4_UNDER,
            },
        ),
        (DashboardUpdateIn, {"schema_version": INT4_OVER}),
        (DashboardUpdateIn, {"expected_version": INT4_OVER}),
        (
            ReplaceLayoutIn,
            {"expected_version": 1, "schema_version": INT4_OVER, "nodes": []},
        ),
        (ReplaceLayoutIn, {"expected_version": INT4_OVER, "nodes": []}),
        (
            EditBatch,
            {
                "expected_version": INT4_OVER,
                "edits": [{"node_id": str(uuid.uuid4()), "geometry": {"x": 1}}],
            },
        ),
        (
            DashboardExportIn,
            {
                "schema_version": INT4_OVER,
                "name": "D",
                "design_width": 1920,
                "design_height": 1080,
            },
        ),
        (ColumnCreateIn, {"key": "c1", "name": "列", "order_index": INT4_OVER}),
        (ColumnUpdateIn, {"order_index": INT4_OVER}),
        (TemplateUpdateIn, {"name": "T", "expected_version": INT4_OVER}),
        (ScheduleUpdateIn, {"name": "S", "expected_version": INT4_OVER}),
    ],
)
def test_bug113_int4_schema_fields_reject_out_of_range(
    model: type[BaseModel], payload: dict[str, Any]
) -> None:
    """验证对应 INT4 列的入参模型拒绝越界整型。Args: model, payload。"""
    with pytest.raises(ValidationError):
        model.model_validate(payload)


async def test_bug113_report_save_version_uses_sql_increment() -> None:
    """验证报表版本更新通过列自增避免 INT4 参数溢出。"""
    statements: list[Any] = []

    class _CapturingSession:
        """捕获待执行语句的假会话。"""

        async def execute(self, statement: Any) -> Any:
            """记录语句并返回空结果桩。Args: statement。"""
            statements.append(statement)
            result = MagicMock()
            result.scalar_one_or_none.return_value = None
            return result

    session = _CapturingSession()
    await template_crud.save_version(
        session,  # pyright: ignore[reportArgumentType]
        uuid.uuid4(),
        INT4_MAX,
        {"name": "T"},
    )
    await schedule_crud.save_version(
        session,  # pyright: ignore[reportArgumentType]
        uuid.uuid4(),
        INT4_MAX,
        {"name": "S"},
    )
    for statement in statements:
        compiled = statement.compile(dialect=postgresql.dialect())
        sql_text = str(compiled)
        assert "row_version=(" in sql_text
        assert ".row_version + " in sql_text
        assert (INT4_MAX + 1) not in compiled.params.values()

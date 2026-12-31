"""验证台账 TDengine 改时删表、公式绑定引用守卫、孤儿判定与列来源切换契约。"""

import datetime as dt
import uuid
from dataclasses import dataclass, field
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import run_after_commit_hooks
from platform_server.apps.dataset.api import dataset_formulas
from platform_server.apps.dataset.crud import TdengineRecordStore
from platform_server.apps.dataset.crud.session_route import (
    DATASET_RECORD_STORE_KEY,
)
from platform_server.apps.dataset.errors import (
    DatasetFormulaInUse,
    DatasetRecordSlotTaken,
)
from platform_server.apps.dataset.formula import (
    ColumnFormula,
    FormulaLibrary,
    FxEntry,
    FxParam,
    build_plan,
)
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetFormula,
    DatasetRecord,
    DatasetTable,
)
from platform_server.apps.dataset.schemas import (
    ColumnUpdateIn,
    FormulaUsageOut,
)
from platform_server.apps.dataset.services import (
    column_service,
    formula_library,
    formula_usage,
    library_service,
    record_write,
    table_service,
)
from platform_server.apps.dataset.services.record_history import ComputeScope
from platform_server.apps.modeling.models import ModelingBinding
from platform_server.apps.modeling.schemas import ModelBindingUpdateIn
from platform_server.apps.modeling.services import (
    Actor,
    binding_service,
    model_service,
)

TABLE_ID = uuid.UUID("0192f0cc-0000-7000-8000-000000000003")  # 测试台账标识
COL_ID = uuid.UUID("0192f0cc-0000-7000-8000-000000000004")  # 测试列标识
FX_ID = uuid.UUID("0192f0cc-0000-7000-8000-000000000005")  # 测试公式标识
BINDING_ID = uuid.UUID("0192f0cc-0000-7000-8000-000000000006")  # 绑定标识
VERSION_ID = uuid.UUID("0192f0cc-0000-7000-8000-000000000007")  # 模型版本标识
SOURCE_ID = uuid.UUID("0192f0cc-0000-7000-8000-000000000008")  # 数据源标识
NOW = dt.datetime(2026, 8, 25, 0, 0, tzinfo=dt.UTC)  # 固定测试时间


@dataclass
class _StubSession:
    """支持提交后钩子与删除记录的异步会话替身。"""

    info: dict[str, object] = field(default_factory=dict[str, object])
    flushes: int = 0
    deleted: list[object] = field(default_factory=list[object])

    async def flush(self) -> None:
        """记录刷新调用次数。"""
        self.flushes += 1

    async def delete(self, row: object) -> None:
        """记录待删除实体。Args: row。"""
        self.deleted.append(row)


def _formula_row(code: str = "fx_bound") -> DatasetFormula:
    """构造自定义公式库记录。Args: code。"""
    return DatasetFormula(
        id=FX_ID,
        code=code,
        name="绑定公式",
        category="custom",
        expression="PREDICT('fx_bound', {x})",
        params_json=[{"name": "x", "kind": "column"}],
        description=None,
        is_builtin=False,
        is_enabled=True,
        created_at=NOW,
        updated_at=NOW,
    )


def _binding_row(fx_code: str = "fx_bound") -> ModelingBinding:
    """构造测试用模型公式绑定记录。Args: fx_code。"""
    return ModelingBinding(
        id=BINDING_ID,
        fx_code=fx_code,
        model_version_id=VERSION_ID,
        param_map_json=[{"param": "x", "feature": "x"}],
        param_names_snapshot=["x"],
        is_enabled=True,
        created_by="u1",
        created_by_name="tester",
        created_at=NOW,
        updated_at=NOW,
    )


def _table() -> DatasetTable:
    """构造测试用数据台账记录。"""
    return DatasetTable(
        id=TABLE_ID,
        code="energy",
        name="能耗",
        collect_mode="manual",
        is_enabled=True,
        created_at=NOW,
        updated_at=NOW,
    )


def _column(
    *,
    source: str,
    node_key: str | None = None,
    formula: str | None = None,
    formula_deps: dict[str, Any] | None = None,
) -> DatasetColumn:
    """构造测试用台账列记录。Args: source, node_key, formula, formula_deps。"""
    return DatasetColumn(
        id=COL_ID,
        table_id=TABLE_ID,
        key="metric",
        name="指标",
        unit=None,
        decimals=None,
        data_type="number",
        source=source,
        agg="avg",
        node_key=node_key,
        formula=formula,
        formula_deps=formula_deps,
        order_index=0,
        is_required=False,
        default_value=None,
        created_at=NOW,
        updated_at=NOW,
    )


async def test_persist_inserts_before_deleting_when_timestamp_changes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证台账记录改时间戳时先插入新行再删除原行且插入失败保留原行。

    Args: monkeypatch。
    """
    store = MagicMock(spec=TdengineRecordStore)
    stub = _StubSession(info={DATASET_RECORD_STORE_KEY: store})
    session = cast("AsyncSession", stub)
    row_id = uuid.uuid4()
    record = DatasetRecord(
        table_id=TABLE_ID,
        ts=NOW,
        row_id=row_id,
        values_json={"v": 1},
        source="manual",
        created_at=NOW,
        updated_at=NOW,
    )
    scope = ComputeScope(
        build_plan([ColumnFormula("d", "两倍", "{v} * 2")], {"v", "d"}),
        {},
        dt.UTC,
    )
    draft = record_write._Draft(
        ts=NOW + dt.timedelta(hours=1), values={"v": 2}, overrides={}
    )
    monkeypatch.setattr(
        record_write, "require_table", AsyncMock(return_value=_table())
    )

    order: list[str] = []

    async def fake_insert(_session: AsyncSession, moved: DatasetRecord) -> None:
        """记录插入顺序并校验迁移时间戳。Args: _session, moved。"""
        assert moved.ts == draft.ts
        order.append("insert")

    async def fake_delete(
        _session: AsyncSession, original: DatasetRecord
    ) -> None:
        """记录删除顺序并校验原记录时间戳。Args: _session, original。"""
        assert original.ts == NOW
        order.append("delete")

    monkeypatch.setattr(record_write.record_crud, "insert_one", fake_insert)
    monkeypatch.setattr(record_write.record_crud, "delete_one", fake_delete)

    moved = await record_write._persist(session, scope, record, draft)
    assert moved.ts == draft.ts
    assert order == ["insert", "delete"]

    delete_spy = AsyncMock()
    monkeypatch.setattr(
        record_write.record_crud,
        "insert_one",
        AsyncMock(side_effect=DatasetRecordSlotTaken("slot taken")),
    )
    monkeypatch.setattr(record_write.record_crud, "delete_one", delete_spy)
    with pytest.raises(DatasetRecordSlotTaken):
        await record_write._persist(session, scope, record, draft)
    delete_spy.assert_not_awaited()


@pytest.mark.parametrize("is_forced", [True, False], ids=["forced", "empty"])
async def test_delete_table_defers_tdengine_subtable_drop_after_commit(
    monkeypatch: pytest.MonkeyPatch, is_forced: bool
) -> None:
    """验证外部时序后端删表无论强删或空表均在提交后清理子表。

    Args: monkeypatch, is_forced。
    """
    table = _table()
    store = MagicMock(spec=TdengineRecordStore)
    store.has_rows = AsyncMock(return_value=False)
    store.delete_by_table = AsyncMock(return_value=5 if is_forced else 0)
    delete_table_row = AsyncMock()
    monkeypatch.setattr(
        table_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        table_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        table_service.column_crud,
        "external_dependents_of",
        AsyncMock(return_value=[]),
    )
    monkeypatch.setattr(table_service.table_crud, "delete", delete_table_row)

    stub = _StubSession(info={DATASET_RECORD_STORE_KEY: store})
    session = cast("AsyncSession", stub)
    await table_service.delete_table(
        session, table_id=TABLE_ID, is_forced=is_forced
    )

    delete_table_row.assert_awaited_once_with(session, table)
    store.delete_by_table.assert_not_awaited()

    await run_after_commit_hooks(session)
    store.delete_by_table.assert_awaited_once_with(TABLE_ID)


async def test_delete_table_tdengine_cleanup_on_db_fail_and_cleanup_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证关系库删表失败不删子表，提交后清理失败仅记告警。

    Args: monkeypatch。
    """
    table = _table()
    store = MagicMock(spec=TdengineRecordStore)
    store.delete_by_table = AsyncMock(side_effect=RuntimeError("tdengine down"))
    monkeypatch.setattr(
        table_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        table_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        table_service.table_crud,
        "delete",
        AsyncMock(side_effect=RuntimeError("pg error")),
    )

    failed_stub = _StubSession(info={DATASET_RECORD_STORE_KEY: store})
    with pytest.raises(RuntimeError, match="pg error"):
        await table_service.delete_table(
            cast("AsyncSession", failed_stub),
            table_id=TABLE_ID,
            is_forced=True,
        )
    await run_after_commit_hooks(cast("AsyncSession", failed_stub))
    store.delete_by_table.assert_not_awaited()

    monkeypatch.setattr(table_service.table_crud, "delete", AsyncMock())
    warn = MagicMock()
    monkeypatch.setattr(table_service._logger, "warning", warn)
    ok_stub = _StubSession(info={DATASET_RECORD_STORE_KEY: store})
    await table_service.delete_table(
        cast("AsyncSession", ok_stub), table_id=TABLE_ID, is_forced=True
    )
    await run_after_commit_hooks(cast("AsyncSession", ok_stub))
    store.delete_by_table.assert_awaited_once_with(TABLE_ID)
    warn.assert_called_once()


async def test_delete_formula_blocks_modeling_binding_and_route_wires_checker(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删公式拦截模型公式绑定引用，且删除接口接入绑定查询器。

    Args: monkeypatch。
    """
    row = _formula_row("fx_bound")
    library = FormulaLibrary.of(
        [
            FxEntry(
                code="fx_bound",
                name="绑定公式",
                expression="PREDICT('fx_bound', {x})",
                params=(FxParam(name="x"),),
            )
        ]
    )
    monkeypatch.setattr(
        library_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        library_service, "require_formula", AsyncMock(return_value=row)
    )
    monkeypatch.setattr(
        library_service, "load_library", AsyncMock(return_value=library)
    )
    monkeypatch.setattr(
        library_service, "find_usages", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        model_service.binding_crud,
        "get_by_code",
        AsyncMock(return_value=_binding_row("fx_bound")),
    )

    stub = _StubSession()
    session = cast("AsyncSession", stub)
    assert await model_service.has_formula_binding(session, "fx_bound") is True

    with pytest.raises(
        DatasetFormulaInUse, match="该公式仍被模型公式绑定引用"
    ) as raised:
        await dataset_formulas.delete_formula(
            FX_ID, session, cast("Any", object())
        )
    assert raised.value.http_status == 409
    assert stub.deleted == []

    monkeypatch.setattr(
        model_service.binding_crud,
        "get_by_code",
        AsyncMock(return_value=None),
    )
    assert await model_service.has_formula_binding(session, "fx_bound") is False
    response = await dataset_formulas.delete_formula(
        FX_ID, session, cast("Any", object())
    )
    assert response.status_code == 204
    assert stub.deleted == [row]


async def test_update_binding_computes_is_orphaned_from_formula_library(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证更新模型绑定依据公式库真实存在性计算孤儿状态。Args: monkeypatch。"""
    actor = Actor("u1", "tester", "198.51.100.1")
    usage = FormulaUsageOut(
        table_id=TABLE_ID,
        table_code="energy",
        table_name="能耗",
        column_id=COL_ID,
        column_key="pred",
        column_name="预测",
        formula="@fx_bound({x})",
        is_direct=True,
    )
    monkeypatch.setattr(
        binding_service,
        "require_binding",
        AsyncMock(return_value=_binding_row("fx_bound")),
    )

    async def fake_set_enabled(
        _session: AsyncSession,
        *,
        binding: ModelingBinding,
        is_enabled: bool,
        actor: Actor,
    ) -> ModelingBinding:
        """返回启用状态已更新的绑定记录。

        Args: _session, binding, is_enabled, actor。
        """
        del actor
        binding.is_enabled = is_enabled
        return binding

    monkeypatch.setattr(binding_service, "set_enabled", fake_set_enabled)
    monkeypatch.setattr(
        formula_usage, "find_usages", AsyncMock(return_value=[usage])
    )

    monkeypatch.setattr(
        formula_library,
        "load_library",
        AsyncMock(return_value=FormulaLibrary.of([])),
    )
    orphaned = await model_service.update_binding(
        cast("AsyncSession", _StubSession()),
        binding_id=BINDING_ID,
        payload=ModelBindingUpdateIn(is_enabled=False),
        actor=actor,
    )
    assert orphaned.is_orphaned is True

    present = FormulaLibrary.of(
        [
            FxEntry(
                code="fx_bound",
                name="绑定公式",
                expression="PREDICT('fx_bound', {x})",
                params=(FxParam(name="x"),),
            )
        ]
    )
    monkeypatch.setattr(
        formula_library, "load_library", AsyncMock(return_value=present)
    )
    linked = await model_service.update_binding(
        cast("AsyncSession", _StubSession()),
        binding_id=BINDING_ID,
        payload=ModelBindingUpdateIn(is_enabled=False),
        actor=actor,
    )
    assert linked.is_orphaned is False


async def test_update_column_clears_stale_node_key_and_formula_on_switch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证切换台账列来源时自动清空不再适用的点位键或公式字段。

    Args: monkeypatch。
    """
    node_key = f"{SOURCE_ID}:temp"
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        column_service, "require_table", AsyncMock(return_value=_table())
    )
    monkeypatch.setattr(column_service, "lock_point_references", AsyncMock())
    monkeypatch.setattr(column_service, "check_point_aggregate", AsyncMock())
    monkeypatch.setattr(
        column_service.column_crud, "list_by_table", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        column_service,
        "compile_for_save",
        AsyncMock(return_value={"referenced_keys": ["a"]}),
    )
    session = cast("AsyncSession", _StubSession())

    point_to_manual = _column(source="point", node_key=node_key)
    monkeypatch.setattr(
        column_service,
        "require_column",
        AsyncMock(return_value=point_to_manual),
    )
    manual_out = await column_service.update_column(
        session,
        table_id=TABLE_ID,
        column_id=COL_ID,
        payload=ColumnUpdateIn(source="manual"),
    )
    assert manual_out.source == "manual"
    assert manual_out.node_key is None
    assert manual_out.formula is None
    assert manual_out.formula_deps is None

    point_to_formula = _column(source="point", node_key=node_key)
    monkeypatch.setattr(
        column_service,
        "require_column",
        AsyncMock(return_value=point_to_formula),
    )
    formula_out = await column_service.update_column(
        session,
        table_id=TABLE_ID,
        column_id=COL_ID,
        payload=ColumnUpdateIn(source="formula", formula="{a} + 1"),
    )
    assert formula_out.source == "formula"
    assert formula_out.node_key is None
    assert formula_out.formula == "{a} + 1"

    formula_to_manual = _column(
        source="formula",
        formula="{a} + 1",
        formula_deps={"referenced_keys": ["a"]},
    )
    monkeypatch.setattr(
        column_service,
        "require_column",
        AsyncMock(return_value=formula_to_manual),
    )
    cleared_manual = await column_service.update_column(
        session,
        table_id=TABLE_ID,
        column_id=COL_ID,
        payload=ColumnUpdateIn(source="manual"),
    )
    assert cleared_manual.source == "manual"
    assert cleared_manual.formula is None
    assert cleared_manual.formula_deps is None

    formula_to_point = _column(
        source="formula",
        formula="{a} + 1",
        formula_deps={"referenced_keys": ["a"]},
    )
    monkeypatch.setattr(
        column_service,
        "require_column",
        AsyncMock(return_value=formula_to_point),
    )
    point_out = await column_service.update_column(
        session,
        table_id=TABLE_ID,
        column_id=COL_ID,
        payload=ColumnUpdateIn(source="point", node_key=node_key),
    )
    assert point_out.source == "point"
    assert point_out.node_key == node_key
    assert point_out.formula is None
    assert point_out.formula_deps is None

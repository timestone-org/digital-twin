"""验证台账、列与公式库写路径的单次查询去重、强删跳过依赖与重排守卫。"""

import uuid
from datetime import UTC, datetime
from typing import cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.crud import (
    column_crud,
    formula_crud,
    table_crud,
)
from platform_server.apps.dataset.errors import (
    DatasetColumnInUse,
    DatasetColumnKeyTaken,
    DatasetFormulaCodeTaken,
)
from platform_server.apps.dataset.formula import (
    FormulaLibrary,
    FxEntry,
    FxParam,
)
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetFormula,
    DatasetTable,
)
from platform_server.apps.dataset.schemas import (
    ColumnCreateIn,
    ColumnReorderIn,
    FormulaCreateIn,
    FormulaParamIn,
    TableCreateIn,
)
from platform_server.apps.dataset.services import (
    column_service,
    library_service,
    table_service,
)

TABLE_ID = uuid.UUID("0192f0c0-0000-7000-8000-00000000d101")  # 测试台账标识
COL_ID_1 = uuid.UUID("0192f0c0-0000-7000-8000-00000000d102")  # 测试列一标识
COL_ID_2 = uuid.UUID("0192f0c0-0000-7000-8000-00000000d103")  # 测试列二标识
COL_ID_3 = uuid.UUID("0192f0c0-0000-7000-8000-00000000d104")  # 测试列三标识
FX_ID = uuid.UUID("0192f0c0-0000-7000-8000-00000000d105")  # 测试公式标识
NOW = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)  # 测试固定时间戳


def _table(code: str = "shift", name: str = "班次") -> DatasetTable:
    """构造测试用台账模型。Args: code, name。"""
    return DatasetTable(
        id=TABLE_ID,
        code=code,
        name=name,
        collect_mode="manual",
        is_enabled=True,
        created_at=NOW,
        updated_at=NOW,
    )


def _column(
    key: str,
    *,
    column_id: uuid.UUID,
    order_index: int,
    source: str = "manual",
) -> DatasetColumn:
    """构造测试用台账列模型。Args: key, column_id, order_index, source。"""
    return DatasetColumn(
        id=column_id,
        table_id=TABLE_ID,
        key=key,
        name=key,
        unit=None,
        decimals=None,
        data_type="number",
        source=source,
        agg="avg",
        node_key=None,
        formula=None,
        formula_deps=None,
        order_index=order_index,
        is_required=False,
        default_value=None,
        created_at=NOW,
        updated_at=NOW,
    )


def _fake_session() -> AsyncSession:
    """构造测试用异步数据库会话桩。"""
    session = MagicMock(spec=AsyncSession)
    session.flush = AsyncMock()
    return cast("AsyncSession", session)


async def test_create_table_skips_precheck_and_relies_on_flush_unique(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建台账直接由唯一约束兜底而不再前置查库，且保留 CRUD 读方法。

    Args: monkeypatch。
    """
    assert hasattr(table_crud, "get_by_code")
    assert hasattr(table_crud, "all_codes")
    monkeypatch.setattr(
        table_service.table_crud,
        "get_by_code",
        AsyncMock(side_effect=AssertionError("create_table 不应前置查库")),
    )

    def add_table(_session: AsyncSession, table: DatasetTable) -> None:
        """为新建台账填充标识与时间戳。Args: _session, table。"""
        table.id = TABLE_ID
        table.created_at = NOW
        table.updated_at = NOW

    flush_unique = AsyncMock()
    monkeypatch.setattr(table_service.table_crud, "add", add_table)
    monkeypatch.setattr(table_service, "flush_unique", flush_unique)

    created = await table_service.create_table(
        _fake_session(),
        payload=TableCreateIn(code="shift_output", name="班次产量"),
    )

    assert created.code == "shift_output"
    flush_unique.assert_awaited_once()
    assert flush_unique.await_args is not None
    assert (
        flush_unique.await_args.kwargs["constraint"]
        == table_service.TABLE_CODE_CONSTRAINT
    )


async def test_create_formula_deduplicates_with_single_library_load(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建库公式仅加载一次快照判重并维持 409 优先于 400 的顺序。

    Args: monkeypatch。
    """
    assert hasattr(formula_crud, "get_by_code")
    disabled_existing = FxEntry(
        code="dup_fx",
        name="已停用旧公式",
        expression="{x} + 1",
        params=(FxParam(name="x"),),
        is_enabled=False,
    )
    library = FormulaLibrary.of([disabled_existing])
    load_library = AsyncMock(return_value=library)
    monkeypatch.setattr(
        library_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        library_service.formula_crud,
        "get_by_code",
        AsyncMock(
            side_effect=AssertionError("create_formula 不应调 get_by_code")
        ),
    )
    monkeypatch.setattr(library_service, "load_library", load_library)

    with pytest.raises(DatasetFormulaCodeTaken):
        await library_service.create_formula(
            _fake_session(),
            payload=FormulaCreateIn(
                code="dup_fx",
                name="冲突优先于语法错",
                expression="(((invalid",
                params=[FormulaParamIn(name="x")],
            ),
        )
    load_library.assert_awaited_once()

    def add_formula(_session: AsyncSession, row: DatasetFormula) -> None:
        """为新建公式填充标识与时间戳。Args: _session, row。"""
        row.id = FX_ID
        row.created_at = NOW
        row.updated_at = NOW

    flush_unique = AsyncMock()
    monkeypatch.setattr(library_service.formula_crud, "add", add_formula)
    monkeypatch.setattr(library_service, "flush_unique", flush_unique)

    created = await library_service.create_formula(
        _fake_session(),
        payload=FormulaCreateIn(
            code="fresh_fx",
            name="新公式",
            expression="{x} * 2",
            params=[FormulaParamIn(name="x")],
        ),
    )

    assert created.code == "fresh_fx"
    assert load_library.await_count == 2
    flush_unique.assert_awaited_once()


async def test_create_column_uses_single_list_query_for_dup_check_and_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建列仅单次拉取列列表即完成判重（409 优先）与默认排序计算。

    Args: monkeypatch。
    """
    assert not hasattr(column_crud, "get_by_key")
    assert not hasattr(column_crud, "next_order_index")
    table = _table()
    existing = [
        _column("taken", column_id=COL_ID_1, order_index=0),
        _column("other", column_id=COL_ID_2, order_index=4),
    ]
    list_by_table = AsyncMock(return_value=existing)
    lock_points = AsyncMock(
        side_effect=AssertionError("重名冲突时不应锁定点位引用")
    )
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        column_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        column_service.column_crud, "list_by_table", list_by_table
    )
    monkeypatch.setattr(column_service, "lock_point_references", lock_points)
    monkeypatch.setattr(column_service, "check_point_aggregate", AsyncMock())
    monkeypatch.setattr(column_service, "flush_unique", AsyncMock())

    with pytest.raises(DatasetColumnKeyTaken):
        await column_service.create_column(
            _fake_session(),
            table_id=TABLE_ID,
            payload=ColumnCreateIn(
                key="taken",
                name="重复列",
                source="point",
                node_key=None,
            ),
        )
    list_by_table.assert_awaited_once()
    lock_points.assert_not_awaited()

    def add_column(_session: AsyncSession, column: DatasetColumn) -> None:
        """为新建列填充标识与时间戳。Args: _session, column。"""
        column.id = COL_ID_3
        column.created_at = NOW
        column.updated_at = NOW

    monkeypatch.setattr(column_service.column_crud, "add", add_column)

    appended = await column_service.create_column(
        _fake_session(),
        table_id=TABLE_ID,
        payload=ColumnCreateIn(key="appended", name="追加列"),
    )
    assert appended.order_index == 5
    assert list_by_table.await_count == 2

    explicit = await column_service.create_column(
        _fake_session(),
        table_id=TABLE_ID,
        payload=ColumnCreateIn(key="explicit", name="指定位", order_index=2),
    )
    assert explicit.order_index == 2
    assert list_by_table.await_count == 3


async def test_delete_column_forced_skips_dependency_scans(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证强删台账列跳过同表与跨表依赖扫描并保持原有锁序。

    Args: monkeypatch。
    """
    table = _table()
    column = _column("v", column_id=COL_ID_1, order_index=0)
    events: list[str] = []

    async def fake_lock(
        _session: AsyncSession, *, is_editing_library: bool
    ) -> None:
        """记录共享锁获取。Args: _session, is_editing_library。"""
        assert not is_editing_library
        events.append("lock_definitions")

    async def fake_require_table(
        _session: AsyncSession, _table_id: uuid.UUID, *, lock: str | None = None
    ) -> DatasetTable:
        """记录删表锁获取。Args: _session, _table_id, lock。"""
        events.append(f"require_table:{lock}")
        return table

    async def fake_require_column(
        _session: AsyncSession,
        *,
        table_id: uuid.UUID,
        column_id: uuid.UUID,
        should_lock: bool = False,
    ) -> DatasetColumn:
        """记录删列行锁获取。

        Args: _session, table_id, column_id, should_lock。
        """
        del table_id, column_id
        events.append(f"require_column:lock={should_lock}")
        return column

    async def fake_delete(
        _session: AsyncSession, target: DatasetColumn
    ) -> None:
        """记录删除调用。Args: _session, target。"""
        assert target.id == COL_ID_1
        events.append("delete")

    dependents_of = AsyncMock(
        side_effect=AssertionError("强删列不应扫描同表依赖")
    )
    external_dependents_of = AsyncMock(
        side_effect=AssertionError("强删列不应扫描跨表依赖")
    )
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", fake_lock
    )
    monkeypatch.setattr(column_service, "require_table", fake_require_table)
    monkeypatch.setattr(column_service, "require_column", fake_require_column)
    monkeypatch.setattr(
        column_service.column_crud, "dependents_of", dependents_of
    )
    monkeypatch.setattr(
        column_service.column_crud,
        "external_dependents_of",
        external_dependents_of,
    )
    monkeypatch.setattr(column_service.column_crud, "delete", fake_delete)

    await column_service.delete_column(
        _fake_session(),
        table_id=TABLE_ID,
        column_id=COL_ID_1,
        is_forced=True,
    )

    assert events == [
        "lock_definitions",
        "require_table:delete",
        "require_column:lock=True",
        "delete",
    ]
    dependents_of.assert_not_awaited()
    external_dependents_of.assert_not_awaited()


async def test_delete_column_unforced_rejects_external_dependents(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非强删仍检测跨表引用并返回列占用冲突。Args: monkeypatch。"""
    table = _table()
    other_table = _table(code="other", name="其他表")
    column = _column("v", column_id=COL_ID_1, order_index=0)
    ref_column = _column("ref", column_id=COL_ID_2, order_index=0)
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        column_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        column_service, "require_column", AsyncMock(return_value=column)
    )
    monkeypatch.setattr(
        column_service.column_crud,
        "dependents_of",
        AsyncMock(return_value=[]),
    )
    monkeypatch.setattr(
        column_service.column_crud,
        "external_dependents_of",
        AsyncMock(return_value=[(ref_column, other_table)]),
    )
    delete_mock = AsyncMock()
    monkeypatch.setattr(column_service.column_crud, "delete", delete_mock)

    with pytest.raises(DatasetColumnInUse):
        await column_service.delete_column(
            _fake_session(), table_id=TABLE_ID, column_id=COL_ID_1
        )
    delete_mock.assert_not_awaited()


async def test_reorder_columns_unique_order_sorts_in_memory_keeping_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证序号互异时列重排在内存排序免二次查表查列且保留共享定义锁。

    Args: monkeypatch。
    """
    table = _table()
    col_a = _column("a", column_id=COL_ID_1, order_index=0)
    col_b = _column("b", column_id=COL_ID_2, order_index=1)
    col_c = _column("c", column_id=COL_ID_3, order_index=2)
    lock_definitions = AsyncMock()
    require_table = AsyncMock(return_value=table)
    list_by_table = AsyncMock(return_value=[col_a, col_b, col_c])
    session = _fake_session()
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", lock_definitions
    )
    monkeypatch.setattr(column_service, "require_table", require_table)
    monkeypatch.setattr(
        column_service.column_crud, "list_by_table", list_by_table
    )

    ordered = await column_service.reorder_columns(
        session,
        table_id=TABLE_ID,
        payload=ColumnReorderIn(column_ids=[COL_ID_3, COL_ID_1, COL_ID_2]),
    )

    assert [item.key for item in ordered] == ["c", "a", "b"]
    assert [item.order_index for item in ordered] == [0, 1, 2]
    lock_definitions.assert_awaited_once_with(session, is_editing_library=False)
    require_table.assert_awaited_once_with(session, TABLE_ID)
    list_by_table.assert_awaited_once_with(session, TABLE_ID)
    cast("AsyncMock", session.flush).assert_awaited_once()


async def test_reorder_columns_tied_order_falls_back_to_db_list_only(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证存在并列序号时回退数据库排序以保序，同时免除二次查表并保留共享锁。

    Args: monkeypatch。
    """
    table = _table()
    col_a = _column("a", column_id=COL_ID_1, order_index=0)
    col_b = _column("B", column_id=COL_ID_2, order_index=1)
    lock_definitions = AsyncMock()
    require_table = AsyncMock(return_value=table)
    list_by_table = AsyncMock(side_effect=[[col_a, col_b], [col_b, col_a]])
    session = _fake_session()
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", lock_definitions
    )
    monkeypatch.setattr(column_service, "require_table", require_table)
    monkeypatch.setattr(
        column_service.column_crud, "list_by_table", list_by_table
    )

    ordered = await column_service.reorder_columns(
        session,
        table_id=TABLE_ID,
        payload=ColumnReorderIn(column_ids=[COL_ID_2]),
    )

    assert [item.key for item in ordered] == ["B", "a"]
    lock_definitions.assert_awaited_once_with(session, is_editing_library=False)
    require_table.assert_awaited_once_with(session, TABLE_ID)
    assert list_by_table.await_count == 2
    cast("AsyncMock", session.flush).assert_awaited_once()

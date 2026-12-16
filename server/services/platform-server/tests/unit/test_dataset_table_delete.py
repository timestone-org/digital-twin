"""台账删表的数据探测与按时间窗分批清行契约。

⚠ `dataset_records` 是按 7 天切块、30 天压缩的超表且无外键级联：删表必须避免
全表 `COUNT(*)` 和无 `ts` 界限的整表 `DELETE`，按 7 天双边界分批清行，并仅在
PostgreSQL 会话内放宽 `SET LOCAL statement_timeout`。
"""

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import (
    JSON,
    CheckConstraint,
    MetaData,
    event,
    insert,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    create_async_engine,
)
from sqlalchemy.pool import StaticPool
from sqlalchemy.schema import DefaultClause

from platform_server.apps.dataset.crud import record_crud
from platform_server.apps.dataset.errors import (
    DatasetTableInUse,
    DatasetTableNotEmpty,
)
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetRecord,
    DatasetTable,
)
from platform_server.apps.dataset.services import table_service
from platform_server.settings import DB_SCHEMA

BASE_TS = datetime(2026, 1, 1, 0, 0, tzinfo=UTC)


def _sqlite_metadata() -> MetaData:
    """将 `dataset_records` 复制为 SQLite 可建表的元数据。"""
    metadata = MetaData()
    source = DatasetRecord.metadata.tables[
        f"{DB_SCHEMA}.{DatasetRecord.__tablename__}"
    ]
    copied = source.to_metadata(metadata)
    for constraint in list(copied.constraints):
        if isinstance(constraint, CheckConstraint):
            copied.constraints.remove(constraint)
    for column in copied.columns:
        if isinstance(column.type, JSONB):
            column.type = JSON()
        default = column.server_default
        if isinstance(default, DefaultClause) and "now()" in str(default.arg):
            column.server_default = DefaultClause(text("CURRENT_TIMESTAMP"))
    return metadata


@pytest.fixture
async def sqlite_engine() -> AsyncIterator[tuple[AsyncEngine, list[str]]]:
    """创建内存 SQLite 引擎并记录执行的 SQL。"""
    statements: list[str] = []
    engine = create_async_engine(
        "sqlite+aiosqlite://",
        poolclass=StaticPool,
        execution_options={"schema_translate_map": {DB_SCHEMA: None}},
    )

    def record_sql(
        _conn: Any,
        _cursor: Any,
        statement: str,
        _parameters: Any,
        _context: Any,
        _is_executemany: bool,
    ) -> None:
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", record_sql)
    async with engine.begin() as connection:
        await connection.run_sync(_sqlite_metadata().create_all)
    statements.clear()
    yield engine, statements
    await engine.dispose()


async def _seed_records(
    session: AsyncSession, table_id: uuid.UUID, moments: list[datetime]
) -> None:
    """插入若干指定时刻的台账行。Args: session, table_id, moments。"""
    await session.execute(
        insert(DatasetRecord),
        [
            {
                "table_id": table_id,
                "ts": moment,
                "row_id": uuid.uuid4(),
                "values_json": {"v": 1},
                "source": "manual",
            }
            for moment in moments
        ],
    )
    await session.flush()


async def test_has_rows_probes_with_limit_one_without_counting(
    sqlite_engine: tuple[AsyncEngine, list[str]],
) -> None:
    engine, statements = sqlite_engine
    target_id = uuid.uuid4()
    other_id = uuid.uuid4()
    async with AsyncSession(engine) as session:
        await _seed_records(session, other_id, [BASE_TS])
        statements.clear()

        assert await record_crud.has_rows(session, target_id) is False
        await _seed_records(session, target_id, [BASE_TS])
        statements.clear()
        assert await record_crud.has_rows(session, target_id) is True

    assert len(statements) == 1
    assert "LIMIT" in statements[0].upper()
    assert "COUNT(" not in statements[0].upper()


async def test_delete_by_table_slices_history_into_bounded_seven_day_windows(
    sqlite_engine: tuple[AsyncEngine, list[str]],
) -> None:
    engine, statements = sqlite_engine
    target_id = uuid.uuid4()
    other_id = uuid.uuid4()
    moments = [
        BASE_TS,
        BASE_TS + timedelta(days=3),
        BASE_TS + timedelta(days=7),
        BASE_TS + timedelta(days=20),
        BASE_TS + timedelta(days=365 * 20),
    ]
    async with AsyncSession(engine) as session:
        await _seed_records(session, target_id, moments)
        await _seed_records(session, other_id, [BASE_TS])
        statements.clear()

        deleted = await record_crud.delete_by_table(session, target_id)

        assert deleted == len(moments)
        assert await record_crud.has_rows(session, target_id) is False
        assert await record_crud.has_rows(session, other_id) is True

    deletes = [
        sql for sql in statements if sql.lstrip().upper().startswith("DELETE")
    ]
    # 5 行覆盖 4 个 7 天窗口（20 年跨度按真实最老行跳跃，不发上千条空删）
    assert len(deletes) == 4
    for sql in deletes:
        assert "ts >=" in sql
        assert "ts <" in sql
    assert not any("statement_timeout" in sql for sql in statements)


async def test_delete_by_table_handles_max_calendar_boundary_rows(
    sqlite_engine: tuple[AsyncEngine, list[str]],
) -> None:
    engine, _statements = sqlite_engine
    target_id = uuid.uuid4()
    near_max = datetime(9999, 12, 28, 0, 0, tzinfo=UTC)
    async with AsyncSession(engine) as session:
        await _seed_records(session, target_id, [near_max])

        deleted = await record_crud.delete_by_table(session, target_id)

        assert deleted == 1
        assert await record_crud.has_rows(session, target_id) is False
        assert await record_crud.delete_by_table(session, target_id) == 0


async def test_delete_by_table_sets_local_statement_timeout_on_postgresql(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    executed: list[str] = []
    timestamps = iter([BASE_TS, None])

    class FakeResult:
        def __init__(
            self, scalar_value: datetime | None, rowcount: int = 0
        ) -> None:
            self._scalar = scalar_value
            self.rowcount = rowcount

        def scalars(self) -> "FakeResult":
            return self

        def first(self) -> datetime | None:
            return self._scalar

    pg_engine = create_async_engine(
        "postgresql+asyncpg://user:pass@localhost/db"
    )
    try:
        async with AsyncSession(pg_engine) as session:

            async def fake_execute(
                statement: Any, *_args: Any, **_kwargs: Any
            ) -> Any:
                sql = str(statement)
                executed.append(sql)
                if sql.lstrip().upper().startswith("SELECT"):
                    return FakeResult(next(timestamps))
                if sql.lstrip().upper().startswith("DELETE"):
                    return FakeResult(None, rowcount=2)
                return FakeResult(None)

            monkeypatch.setattr(session, "execute", fake_execute)
            deleted = await record_crud.delete_by_table(session, uuid.uuid4())
    finally:
        await pg_engine.dispose()

    assert deleted == 2
    assert any("SET LOCAL statement_timeout" in sql for sql in executed)
    timeout_index = next(
        index
        for index, sql in enumerate(executed)
        if "SET LOCAL statement_timeout" in sql
    )
    delete_index = next(
        index
        for index, sql in enumerate(executed)
        if sql.lstrip().upper().startswith("DELETE")
    )
    assert timeout_index < delete_index


def _wire_delete_table_mocks(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[DatasetTable, AsyncMock, AsyncMock, AsyncMock]:
    """装配 delete_table 协作替身，禁用全表 COUNT(*)。Args: monkeypatch。"""
    table = DatasetTable(id=uuid.uuid4(), code="energy", name="能耗")
    fail_count = AsyncMock(
        side_effect=AssertionError("delete_table 不得执行全表 COUNT(*)")
    )
    delete_records = AsyncMock(return_value=12)
    delete_table_row = AsyncMock()
    monkeypatch.setattr(
        table_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        table_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(table_service.record_crud, "count_by_table", fail_count)
    monkeypatch.setattr(
        table_service.record_crud, "delete_by_table", delete_records
    )
    monkeypatch.setattr(table_service.table_crud, "delete", delete_table_row)
    return table, fail_count, delete_records, delete_table_row


async def test_guarded_delete_table_uses_has_rows_instead_of_count(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table, fail_count, delete_records, delete_table_row = (
        _wire_delete_table_mocks(monkeypatch)
    )
    owner = DatasetTable(id=uuid.uuid4(), code="plant", name="汇总")
    column = DatasetColumn(
        table_id=owner.id,
        key="total",
        name="总计",
        data_type="number",
        source="formula",
        agg="avg",
        order_index=0,
        is_required=False,
    )
    session = cast("AsyncSession", SimpleNamespace())

    monkeypatch.setattr(
        table_service.record_crud, "has_rows", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(
        table_service.column_crud,
        "external_dependents_of",
        AsyncMock(return_value=[]),
    )
    with pytest.raises(DatasetTableNotEmpty) as not_empty:
        await table_service.delete_table(
            session, table_id=table.id, is_forced=False
        )
    assert not_empty.value.details[0].code == "table_not_empty"
    delete_records.assert_not_awaited()

    monkeypatch.setattr(
        table_service.column_crud,
        "external_dependents_of",
        AsyncMock(return_value=[(column, owner)]),
    )
    with pytest.raises(DatasetTableInUse) as in_use:
        await table_service.delete_table(
            session, table_id=table.id, is_forced=False
        )
    assert [item.code for item in in_use.value.details] == [
        "table_not_empty",
        "table_referenced",
    ]

    monkeypatch.setattr(
        table_service.record_crud, "has_rows", AsyncMock(return_value=False)
    )
    monkeypatch.setattr(
        table_service.column_crud,
        "external_dependents_of",
        AsyncMock(return_value=[]),
    )
    await table_service.delete_table(
        session, table_id=table.id, is_forced=False
    )
    delete_records.assert_not_awaited()
    delete_table_row.assert_awaited_once_with(session, table)
    fail_count.assert_not_awaited()


async def test_forced_delete_table_deletes_records_without_probing_or_counting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table, fail_count, delete_records, delete_table_row = (
        _wire_delete_table_mocks(monkeypatch)
    )
    monkeypatch.setattr(
        table_service.record_crud,
        "has_rows",
        AsyncMock(side_effect=AssertionError("force 不必探测行")),
    )
    session = cast("AsyncSession", SimpleNamespace())

    await table_service.delete_table(session, table_id=table.id, is_forced=True)

    delete_records.assert_awaited_once_with(session, table.id)
    delete_table_row.assert_awaited_once_with(session, table)
    fail_count.assert_not_awaited()

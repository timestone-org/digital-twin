"""台账写侧过期探测、删列锁序与整表多趟公式误差收敛回归测试。"""

import uuid
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import JSON, CheckConstraint, MetaData, insert, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    create_async_engine,
)
from sqlalchemy.pool import StaticPool
from sqlalchemy.schema import DefaultClause

from platform_server.apps.dataset.crud import record_crud
from platform_server.apps.dataset.errors import DatasetColumnInUse
from platform_server.apps.dataset.formula import (
    ColumnFormula,
    HistoryCache,
    WholeStats,
    build_plan,
)
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetRecord,
    DatasetTable,
)
from platform_server.apps.dataset.schemas import RecordUpdateIn
from platform_server.apps.dataset.services import (
    column_service,
    record_compute,
    record_write,
)
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.record_history import (
    ComputeScope,
    RowTarget,
)
from platform_server.apps.dataset.services.record_values import Actor
from platform_server.apps.dataset.services.record_write import (
    RecordLocator,
    RecordWriter,
)
from platform_server.apps.dataset.services.sessions import Sessions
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
async def sqlite_engine() -> AsyncIterator[AsyncEngine]:
    """创建仅含 `dataset_records` 的内存 SQLite 引擎。"""
    engine = create_async_engine(
        "sqlite+aiosqlite://",
        poolclass=StaticPool,
        execution_options={"schema_translate_map": {DB_SCHEMA: None}},
    )
    async with engine.begin() as connection:
        await connection.run_sync(_sqlite_metadata().create_all)
    yield engine
    await engine.dispose()


class _StubSink:
    """满足 `SetSink` 协议的空集合写入桩。"""

    async def add_to_set(self, key: str, *members: str) -> None:
        del key, members


class _StubSessions:
    """满足 `Sessions` 协议的轻量会话桩。"""

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        async with AsyncSession() as fake:
            yield fake


async def test_has_rows_after_excludes_self_when_row_moves_forward(
    sqlite_engine: AsyncEngine,
) -> None:
    table_id = uuid.uuid4()
    moved_id = uuid.uuid4()
    middle_id = uuid.uuid4()
    t1 = BASE_TS
    t2 = BASE_TS + timedelta(hours=1)
    t3 = BASE_TS + timedelta(hours=2)

    async with AsyncSession(sqlite_engine) as session:
        await session.execute(
            insert(DatasetRecord),
            [
                {
                    "table_id": table_id,
                    "ts": t3,
                    "row_id": moved_id,
                    "values_json": {"v": 1},
                    "source": "manual",
                }
            ],
        )
        await session.flush()

        # 只有本行搬到 t3，按旧时刻 t1 探测并排除本行时不应误报下游过期
        assert not await record_crud.has_rows_after(
            session, table_id=table_id, ts=t1, exclude_row_id=moved_id
        )

        await session.execute(
            insert(DatasetRecord),
            [
                {
                    "table_id": table_id,
                    "ts": t2,
                    "row_id": middle_id,
                    "values_json": {"v": 2},
                    "source": "manual",
                }
            ],
        )
        await session.flush()

        # 中间行 t2 晚于旧时刻 t1、早于新时刻 t3：必须检出下游过期
        assert await record_crud.has_rows_after(
            session, table_id=table_id, ts=t1, exclude_row_id=moved_id
        )


def _make_record_fixture(
    table_id: uuid.UUID, row_id: uuid.UUID, moment: datetime
) -> DatasetRecord:
    """构造单条手工台账行测试夹具。Args: table_id, row_id, moment。"""
    return DatasetRecord(
        table_id=table_id,
        ts=moment,
        row_id=row_id,
        values_json={"v": 10},
        source="manual",
        created_at=BASE_TS,
        updated_at=moment,
    )


def _noop_mark_dirty(
    _session: AsyncSession, _dirty: DatasetDirtyLog, _code: str
) -> None:
    """空报脏桩。"""
    return


async def test_update_record_moving_ts_forward_probes_from_original_ts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table_id = uuid.uuid4()
    row_id = uuid.uuid4()
    t1 = BASE_TS
    t3 = BASE_TS + timedelta(hours=2)
    table = DatasetTable(
        id=table_id, code="shift", name="班次", collect_mode="manual"
    )
    column = DatasetColumn(
        id=uuid.uuid4(),
        table_id=table_id,
        key="v",
        name="产量",
        data_type="number",
        source="manual",
    )
    plan = build_plan(
        [ColumnFormula("diff", "增量", "{v} - PREV({v})")], {"v", "diff"}
    )
    scope = ComputeScope(plan, {}, UTC)
    probed: list[tuple[datetime, uuid.UUID | None]] = []

    async def fake_has_rows_after(
        _session: AsyncSession,
        *,
        table_id: uuid.UUID,
        ts: datetime,
        exclude_row_id: uuid.UUID | None = None,
    ) -> bool:
        assert table_id == table.id
        probed.append((ts, exclude_row_id))
        return True

    writer = RecordWriter(
        dirty=DatasetDirtyLog(sink=_StubSink()),
        timezone=UTC,
        actor=Actor(user_id=str(uuid.uuid4()), name="tester"),
        sessions=cast(Sessions, _StubSessions()),
    )
    monkeypatch.setattr(
        RecordWriter,
        "prepare",
        AsyncMock(return_value=(table, [column], scope)),
    )
    monkeypatch.setattr(
        record_write,
        "require_record",
        AsyncMock(return_value=_make_record_fixture(table_id, row_id, t1)),
    )
    monkeypatch.setattr(
        record_write,
        "_persist",
        AsyncMock(return_value=_make_record_fixture(table_id, row_id, t3)),
    )
    monkeypatch.setattr(record_write, "mark_dirty", _noop_mark_dirty)
    monkeypatch.setattr(
        record_write.record_crud, "has_rows_after", fake_has_rows_after
    )

    async with AsyncSession() as session:
        result = await record_write.update_record(
            session,
            writer,
            locator=RecordLocator(table_id=table_id, row_id=row_id, ts=t1),
            payload=RecordUpdateIn(ts=t3, values={"v": 10}),
        )

    assert result.has_stale_downstream is True
    assert probed == [(t1, row_id)]


def _install_delete_column_trace(
    monkeypatch: pytest.MonkeyPatch,
    table: DatasetTable,
    column: DatasetColumn,
) -> list[str]:
    """挂载记录 `delete_column` 调用顺序的桩函数。

    Args: monkeypatch, table, column。
    """
    events: list[str] = []

    async def fake_lock_definitions(
        _session: AsyncSession, *, is_editing_library: bool
    ) -> None:
        assert not is_editing_library
        events.append("lock_definitions")

    async def fake_require_table(
        _session: AsyncSession,
        requested_id: uuid.UUID,
        *,
        lock: str | None = None,
    ) -> DatasetTable:
        assert requested_id == table.id
        events.append(f"require_table:{lock}")
        return table

    async def fake_require_column(
        _session: AsyncSession,
        *,
        table_id: uuid.UUID,
        column_id: uuid.UUID,
        should_lock: bool = False,
    ) -> DatasetColumn:
        assert table_id == table.id
        assert column_id == column.id
        events.append(f"require_column:lock={should_lock}")
        return column

    async def fake_dependents(
        _session: AsyncSession, *, table_id: uuid.UUID, key: str
    ) -> list[DatasetColumn]:
        assert table_id == table.id
        assert key == column.key
        events.append("dependents_of")
        return []

    async def fake_external(
        _session: AsyncSession, *, table: DatasetTable, key: str
    ) -> list[tuple[DatasetColumn, DatasetTable]]:
        assert table.code == "src"
        assert key == column.key
        events.append("external_dependents_of")
        return []

    async def fake_delete(
        _session: AsyncSession, target: DatasetColumn
    ) -> None:
        assert target.id == column.id
        events.append("delete")

    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", fake_lock_definitions
    )
    monkeypatch.setattr(column_service, "require_table", fake_require_table)
    monkeypatch.setattr(column_service, "require_column", fake_require_column)
    monkeypatch.setattr(
        column_service.column_crud, "dependents_of", fake_dependents
    )
    monkeypatch.setattr(
        column_service.column_crud, "external_dependents_of", fake_external
    )
    monkeypatch.setattr(column_service.column_crud, "delete", fake_delete)
    return events


async def test_delete_column_acquires_table_delete_lock_and_column_lock_first(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table_id = uuid.uuid4()
    column_id = uuid.uuid4()
    table = DatasetTable(id=table_id, code="src", name="来源")
    column = DatasetColumn(
        id=column_id,
        table_id=table_id,
        key="v",
        name="产量",
        data_type="number",
        source="manual",
    )
    events = _install_delete_column_trace(monkeypatch, table, column)

    async with AsyncSession() as session:
        await column_service.delete_column(
            session, table_id=table_id, column_id=column_id
        )

    assert events == [
        "lock_definitions",
        "require_table:delete",
        "require_column:lock=True",
        "dependents_of",
        "external_dependents_of",
        "delete",
    ]


async def test_delete_column_rejects_dependent_visible_after_table_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table_id = uuid.uuid4()
    column_id = uuid.uuid4()
    table = DatasetTable(id=table_id, code="src", name="来源")
    column = DatasetColumn(
        id=column_id,
        table_id=table_id,
        key="v",
        name="产量",
        data_type="number",
        source="manual",
    )
    dependent = DatasetColumn(
        id=uuid.uuid4(),
        table_id=table_id,
        key="doubled",
        name="两倍",
        data_type="number",
        source="formula",
    )
    delete_mock = AsyncMock()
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
        AsyncMock(return_value=[dependent]),
    )
    monkeypatch.setattr(
        column_service.column_crud,
        "external_dependents_of",
        AsyncMock(return_value=[]),
    )
    monkeypatch.setattr(column_service.column_crud, "delete", delete_mock)

    async with AsyncSession() as session:
        with pytest.raises(DatasetColumnInUse):
            await column_service.delete_column(
                session, table_id=table_id, column_id=column_id
            )

    delete_mock.assert_not_awaited()


async def test_compute_row_updates_errors_when_values_match_between_passes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    plan = build_plan(
        [
            ColumnFormula("a", "指标甲", "{x} * 2"),
            ColumnFormula("b", "占比", "{a} / SUM_ALL({a})"),
        ],
        {"x", "a", "b"},
    )
    scope = ComputeScope(plan, {}, UTC)
    cache = HistoryCache(tz=UTC)
    cache.whole_stats = {"a": WholeStats(count=0)}
    monkeypatch.setattr(
        record_compute, "load_history", AsyncMock(return_value=cache)
    )
    # 模拟第 1 趟与第 2 趟值字典相同，但第 2 趟清除了第 1 趟遗留的误差
    passes: list[tuple[dict[str, Any], dict[str, str]]] = [
        ({"a": 10, "b": None}, {"b": "除数为零"}),
        ({"a": 10, "b": None}, {}),
    ]
    call_count = 0

    def fake_evaluate_row(
        _scope: ComputeScope,
        _ts: datetime,
        _values: dict[str, Any],
        _cache: HistoryCache,
    ) -> tuple[dict[str, Any], dict[str, str]]:
        nonlocal call_count
        result = passes[min(call_count, len(passes) - 1)]
        call_count += 1
        return result

    monkeypatch.setattr(record_compute, "evaluate_row", fake_evaluate_row)

    async with AsyncSession() as session:
        computed, errors = await record_compute.compute_row(
            session,
            scope,
            RowTarget(
                table_id=uuid.uuid4(), ts=BASE_TS, current_values={"x": 5}
            ),
        )

    assert computed == {"a": 10, "b": None}
    assert errors == {}


async def test_compute_row_keeps_errors_when_first_pass_returns_empty_values(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    plan = build_plan(
        [
            ColumnFormula("a", "指标甲", "{x} * 2"),
            ColumnFormula("b", "占比", "{a} / SUM_ALL({a})"),
        ],
        {"x", "a", "b"},
    )
    scope = ComputeScope(plan, {}, UTC)
    cache = HistoryCache(tz=UTC)
    cache.whole_stats = {"a": WholeStats(count=0)}
    monkeypatch.setattr(
        record_compute, "load_history", AsyncMock(return_value=cache)
    )

    def fake_evaluate_empty(
        _scope: ComputeScope,
        _ts: datetime,
        _values: dict[str, Any],
        _cache: HistoryCache,
    ) -> tuple[dict[str, Any], dict[str, str]]:
        return {}, {"b": "公式编译失败"}

    monkeypatch.setattr(record_compute, "evaluate_row", fake_evaluate_empty)

    async with AsyncSession() as session:
        computed, errors = await record_compute.compute_row(
            session,
            scope,
            RowTarget(
                table_id=uuid.uuid4(), ts=BASE_TS, current_values={"x": 5}
            ),
        )

    assert computed == {}
    assert errors == {"b": "公式编译失败"}

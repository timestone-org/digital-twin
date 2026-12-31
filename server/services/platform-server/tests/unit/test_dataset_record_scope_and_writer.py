"""验证台账公式作用域单次查表、删行跳过编译与写入器依赖契约。"""

import inspect
import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from platform_server.apps.dataset import deps as dataset_deps
from platform_server.apps.dataset.catalog import (
    DATASET_OVERRIDE,
    DATASET_RECORD_WRITE,
)
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetRecord,
    DatasetTable,
)
from platform_server.apps.dataset.services import record_compute, record_write
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.record_values import Actor
from platform_server.apps.dataset.services.record_write import (
    RecordLocator,
    RecordWriter,
)
from platform_server.container import Container

TABLE_ID = uuid.UUID("0192f0c0-0000-7000-8000-00000000b101")  # 测试台账标识
EXT_TABLE_ID = uuid.UUID("0192f0c0-0000-7000-8000-00000000b102")  # 外部表标识
ROW_ID = uuid.UUID("0192f0c0-0000-7000-8000-00000000b103")  # 测试数据行标识
BASE_TS = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)  # 测试基准时刻


def _column(
    key: str,
    *,
    source: str = "manual",
    formula: str | None = None,
) -> DatasetColumn:
    """构造测试用台账列定义。

    Args: key, source, formula。
    """
    return DatasetColumn(
        id=uuid.uuid4(),
        table_id=TABLE_ID,
        key=key,
        name=key,
        data_type="number",
        source=source,
        formula=formula,
    )


async def test_build_scope_skips_table_queries_without_formula_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证无有效公式列时构造作用域不触发台账表与公式库查询。

    Args: monkeypatch。
    """
    all_codes = AsyncMock()
    code_to_id = AsyncMock()
    library_for = AsyncMock()
    monkeypatch.setattr(record_compute.table_crud, "all_codes", all_codes)
    monkeypatch.setattr(record_compute.table_crud, "code_to_id", code_to_id)
    monkeypatch.setattr(record_compute, "library_for", library_for)
    session = cast("AsyncSession", MagicMock(spec=AsyncSession))
    columns = [
        _column("reading", source="manual"),
        _column("meter", source="point"),
        _column("empty_formula", source="formula", formula=None),
    ]

    scope = await record_compute.build_scope(
        session, columns=columns, timezone=UTC
    )

    assert scope.plan.is_empty
    assert scope.table_ids == {}
    assert scope.timezone is UTC
    all_codes.assert_not_awaited()
    code_to_id.assert_not_awaited()
    library_for.assert_not_awaited()


async def test_build_scope_queries_code_to_id_once_with_formula_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证存在公式列时仅单次查询台账映射并复用为已知表集合。

    Args: monkeypatch。
    """
    mapping = {"main": TABLE_ID, "ext": EXT_TABLE_ID}
    all_codes = AsyncMock()
    code_to_id = AsyncMock(return_value=mapping)
    monkeypatch.setattr(record_compute.table_crud, "all_codes", all_codes)
    monkeypatch.setattr(record_compute.table_crud, "code_to_id", code_to_id)
    session = cast("AsyncSession", MagicMock(spec=AsyncSession))
    columns = [
        _column("x", source="manual"),
        _column("ok_ext", source="formula", formula="{ext.v} + {x}"),
        _column("bad_ext", source="formula", formula="{unknown.v} + {x}"),
    ]

    scope = await record_compute.build_scope(
        session, columns=columns, timezone=UTC
    )

    all_codes.assert_not_awaited()
    code_to_id.assert_awaited_once_with(session)
    assert scope.table_ids == mapping
    assert "ok_ext" in scope.plan.parsed
    assert "bad_ext" in scope.plan.failures
    assert "unknown" in scope.plan.failures["bad_ext"]


async def test_delete_record_skips_build_scope_without_formula_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证无公式列的台账删除记录时跳过公式作用域编译。

    Args: monkeypatch。
    """
    table = DatasetTable(id=TABLE_ID, code="plain", name="纯录入台账")
    record = DatasetRecord(
        table_id=TABLE_ID,
        ts=BASE_TS,
        row_id=ROW_ID,
        values_json={"x": 1},
        source="manual",
    )
    columns = [
        _column("x", source="manual"),
        _column("blank_formula", source="formula", formula=""),
    ]
    build_scope = AsyncMock()
    delete_one = AsyncMock()
    monkeypatch.setattr(
        record_write, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        record_write, "require_record", AsyncMock(return_value=record)
    )
    monkeypatch.setattr(
        record_write.column_crud,
        "list_by_table",
        AsyncMock(return_value=columns),
    )
    monkeypatch.setattr(record_write, "build_scope", build_scope)
    monkeypatch.setattr(record_write.record_crud, "delete_one", delete_one)
    monkeypatch.setattr(record_write, "mark_dirty", lambda *_args: None)
    writer = RecordWriter(
        dirty=MagicMock(spec=DatasetDirtyLog),
        timezone=UTC,
        actor=Actor(user_id="u1", name="tester"),
    )
    session = cast("AsyncSession", MagicMock(spec=AsyncSession))

    result = await record_write.delete_record(
        session,
        writer,
        locator=RecordLocator(table_id=TABLE_ID, row_id=ROW_ID, ts=BASE_TS),
    )

    assert result.deleted_row_id == ROW_ID
    assert result.has_stale_downstream is False
    build_scope.assert_not_awaited()
    delete_one.assert_awaited_once_with(session, record)


async def test_delete_record_builds_scope_when_formula_columns_exist(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证存在公式列的台账删除记录时仍编译作用域以探测下游过期。

    Args: monkeypatch。
    """
    table = DatasetTable(id=TABLE_ID, code="with_fx", name="含公式台账")
    record = DatasetRecord(
        table_id=TABLE_ID,
        ts=BASE_TS,
        row_id=ROW_ID,
        values_json={"x": 1},
        source="manual",
    )
    columns = [
        _column("x", source="manual"),
        _column("diff", source="formula", formula="{x} - PREV({x})"),
    ]
    code_to_id = AsyncMock(return_value={"with_fx": TABLE_ID})
    has_rows_after = AsyncMock(return_value=True)
    delete_one = AsyncMock()
    monkeypatch.setattr(
        record_write, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        record_write, "require_record", AsyncMock(return_value=record)
    )
    monkeypatch.setattr(
        record_write.column_crud,
        "list_by_table",
        AsyncMock(return_value=columns),
    )
    monkeypatch.setattr(record_compute.table_crud, "code_to_id", code_to_id)
    monkeypatch.setattr(
        record_write.record_crud, "has_rows_after", has_rows_after
    )
    monkeypatch.setattr(record_write.record_crud, "delete_one", delete_one)
    monkeypatch.setattr(record_write, "mark_dirty", lambda *_args: None)
    writer = RecordWriter(
        dirty=MagicMock(spec=DatasetDirtyLog),
        timezone=UTC,
        actor=Actor(user_id="u1", name="tester"),
    )
    session = cast("AsyncSession", MagicMock(spec=AsyncSession))

    result = await record_write.delete_record(
        session,
        writer,
        locator=RecordLocator(table_id=TABLE_ID, row_id=ROW_ID, ts=BASE_TS),
    )

    assert result.deleted_row_id == ROW_ID
    assert result.has_stale_downstream is True
    code_to_id.assert_awaited_once_with(session)
    has_rows_after.assert_awaited_once_with(
        session,
        table_id=TABLE_ID,
        ts=BASE_TS,
        exclude_row_id=ROW_ID,
    )
    delete_one.assert_awaited_once_with(session, record)


def test_record_writer_requires_session_and_deps_removes_record_sessions() -> (
    None
):
    """验证记录写入器要求显式会话参数且依赖模块不再暴露会话工厂依赖。"""
    session_param = inspect.signature(RecordWriter.prepare).parameters[
        "session"
    ]
    assert session_param.kind is inspect.Parameter.KEYWORD_ONLY
    assert session_param.default is inspect.Parameter.empty
    assert "sessions" not in RecordWriter.__dataclass_fields__
    assert not hasattr(dataset_deps, "get_record_sessions")
    assert "get_record_sessions" not in dataset_deps.__all__

    dirty = MagicMock(spec=DatasetDirtyLog)
    dataset_sessions = MagicMock()
    container = cast(
        "Container",
        SimpleNamespace(
            dataset=SimpleNamespace(dirty=dirty, timezone=UTC),
            dataset_sessions=dataset_sessions,
        ),
    )
    user_id = uuid.uuid4()
    plain_caller = CallerContext(
        user_id=user_id,
        username="editor",
        role="operator",
        permissions=frozenset({DATASET_RECORD_WRITE}),
    )
    override_caller = CallerContext(
        user_id=user_id,
        username="reviewer",
        role="operator",
        permissions=frozenset({DATASET_RECORD_WRITE, DATASET_OVERRIDE}),
    )

    record_writer = dataset_deps.get_record_writer(container, plain_caller)
    override_writer = dataset_deps.get_override_writer(
        container, override_caller
    )

    assert record_writer.dirty is dirty
    assert record_writer.timezone is UTC
    assert record_writer.actor == Actor(user_id=str(user_id), name="editor")
    assert record_writer.has_override_permission is False
    assert override_writer.actor == Actor(user_id=str(user_id), name="reviewer")
    assert override_writer.has_override_permission is True
    dataset_sessions.assert_not_called()

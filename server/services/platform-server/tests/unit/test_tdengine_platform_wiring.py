"""验证 TDengine 台账会话路由、业务持久化收口与三角色容器装配契约。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.app import _hooks, _probes, _selfcheck
from platform_server.apps.collect.services import TdengineHistorySource
from platform_server.apps.dataset.crud import (
    RecordWindow,
    TdengineRecordStore,
    record_crud,
    retention_crud,
)
from platform_server.apps.dataset.crud.session_route import (
    DATASET_RECORD_STORE_KEY,
    record_store_of,
)
from platform_server.apps.dataset.deps import get_record_sessions
from platform_server.apps.dataset.formula import ColumnFormula, build_plan
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetRecord,
    DatasetTable,
)
from platform_server.apps.dataset.schemas import (
    OverrideBulkClearIn,
    OverrideClearIn,
    OverrideWriteIn,
    RecordCreateIn,
    RecordUpdateIn,
)
from platform_server.apps.dataset.services import (
    record_compute,
    record_overrides,
    record_write,
)
from platform_server.apps.dataset.services.record_history import ComputeScope
from platform_server.apps.dataset.services.record_values import Actor
from platform_server.apps.dataset.services.sessions import (
    PairedSessions,
    Sessions,
    timeseries_sessions_of,
)
from platform_server.container import build_container
from platform_server.deps import _request_transaction
from platform_server.publisher import build_runtime
from platform_server.settings import ROLE_PUBLISHER, ROLE_WORKER, Settings
from platform_server.worker import (
    build_dataset_collector,
    build_dataset_retention,
)
from platform_server.worker import selfcheck as worker_selfcheck

TABLE_A = uuid.UUID("0192f0c0-0000-7000-8000-00000000d001")  # 测试台账标识
BASE_TS = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)  # 测试基准时刻


def _tdengine_settings() -> Settings:
    """构造启用 TDengine 独立时序引擎的完整平台配置。"""
    return Settings(
        db_engine="postgresql",
        db_host="127.0.0.1",
        db_user="dt",
        db_password=SecretStr("dt-pass"),
        db_name="dt",
        timeseries_engine="tdengine",
        timeseries_host="127.0.0.1",
        timeseries_port=16041,
        timeseries_user="root",
        timeseries_password=SecretStr("taosdata"),
        timeseries_db="dt_ts",
        sqlserver_host="127.0.0.1",
        sqlserver_user="sa",
        sqlserver_password=SecretStr("sa-pass"),
        sqlserver_database="ems",
        redis_host="127.0.0.1",
        edge_signing_secret=SecretStr("x" * 32),
        edge_service_key=SecretStr("y" * 32),
        collect_credential_secret=SecretStr("c" * 32),
        objectstore_endpoint="http://127.0.0.1:9000",
        objectstore_bucket="dt-unit",
        objectstore_access_key=SecretStr("ak-unit"),
        objectstore_secret_key=SecretStr("sk-0123456789abcdef"),
    )


async def test_session_routing_and_service_persistence_dispatch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证会话路由键分派及业务写、改时、修正与重算显式调用存储引擎。

    Args: monkeypatch。
    """

    async def stamp_insert(record: DatasetRecord) -> None:
        """为新增瞬态记录补齐时间戳以模拟存储落盘。Args: record。"""
        record.created_at = BASE_TS
        record.updated_at = BASE_TS

    store = MagicMock(spec=TdengineRecordStore)
    store.insert_one = AsyncMock(side_effect=stamp_insert)
    store.save_one = AsyncMock()
    store.save_many = AsyncMock()
    store.delete_one = AsyncMock()
    store.has_rows = AsyncMock(return_value=True)
    store.has_other_rows = AsyncMock(return_value=False)
    store.has_rows_after = AsyncMock(return_value=False)
    store.oldest_ts = AsyncMock(return_value=BASE_TS)
    store.delete_window = AsyncMock(return_value=4)
    store.chunks_in_span = AsyncMock(return_value=[])
    store.reindex_chunk = AsyncMock()

    session = MagicMock(spec=AsyncSession)
    session.info = {DATASET_RECORD_STORE_KEY: store}
    assert record_store_of(session) is store
    assert await record_crud.has_rows(session, TABLE_A) is True
    assert await retention_crud.oldest_ts(session, TABLE_A) == BASE_TS
    assert (
        await retention_crud.delete_window(
            session,
            table_id=TABLE_A,
            from_ts=BASE_TS,
            to_ts=BASE_TS + timedelta(days=1),
        )
        == 4
    )
    assert (
        await retention_crud.chunks_in_span(
            session, since=BASE_TS, until=BASE_TS + timedelta(days=1)
        )
        == []
    )
    await retention_crud.reindex_chunk(session, "ignored")

    @asynccontextmanager
    async def rel_session() -> AsyncIterator[AsyncSession]:
        """产出模拟关系会话。"""
        fresh = MagicMock(spec=AsyncSession)
        fresh.info = {}
        yield fresh

    relational = MagicMock()
    relational.session = rel_session
    paired = PairedSessions(
        relational=cast("Sessions", relational),
        timeseries=cast("Sessions", relational),
        record_store=store,
    )
    async with paired.session() as opened:
        assert record_store_of(opened) is store
    async with timeseries_sessions_of(paired).session() as ts_handle:
        assert record_store_of(ts_handle) is store
        await ts_handle.commit()
        await ts_handle.rollback()
        await ts_handle.flush()

    table = DatasetTable(
        id=TABLE_A, code="t_td", name="台账", collect_mode="manual"
    )
    columns = [
        DatasetColumn(
            id=uuid.uuid4(),
            table_id=TABLE_A,
            key="v",
            name="值",
            data_type="number",
            source="manual",
        ),
        DatasetColumn(
            id=uuid.uuid4(),
            table_id=TABLE_A,
            key="p",
            name="点位",
            data_type="number",
            source="point",
        ),
        DatasetColumn(
            id=uuid.uuid4(),
            table_id=TABLE_A,
            key="d",
            name="两倍",
            data_type="number",
            source="formula",
            formula="{v} * 2",
        ),
    ]
    scope = ComputeScope(
        build_plan([ColumnFormula("d", "两倍", "{v} * 2")], {"v", "p", "d"}),
        {},
        UTC,
    )
    writer = record_write.RecordWriter(
        dirty=MagicMock(),
        timezone=UTC,
        actor=Actor(user_id="u1", name="tester"),
        sessions=paired,
        has_override_permission=True,
    )
    monkeypatch.setattr(
        record_write.RecordWriter,
        "prepare",
        AsyncMock(return_value=(table, columns, scope)),
    )
    monkeypatch.setattr(
        record_write, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(record_write, "mark_dirty", lambda *_a, **_kw: None)
    monkeypatch.setattr(record_overrides, "mark_dirty", lambda *_a, **_kw: None)

    created = await record_write.create_record(
        session,
        writer,
        table_id=TABLE_A,
        payload=RecordCreateIn(ts=BASE_TS, values={"v": 5}),
    )
    assert created.record.computed["d"] == 10
    store.insert_one.assert_awaited_once()

    existing_record = DatasetRecord(
        table_id=TABLE_A,
        ts=BASE_TS,
        row_id=created.record.row_id,
        values_json={"v": 5, "p": 10},
        overrides_json=None,
        computed_json={"d": 10},
        source="manual",
        created_at=BASE_TS,
        updated_at=BASE_TS,
    )
    monkeypatch.setattr(
        record_write, "require_record", AsyncMock(return_value=existing_record)
    )
    monkeypatch.setattr(
        record_overrides,
        "require_record",
        AsyncMock(return_value=existing_record),
    )

    await record_write.update_record(
        session,
        writer,
        locator=record_write.RecordLocator(
            table_id=TABLE_A, row_id=existing_record.row_id, ts=BASE_TS
        ),
        payload=RecordUpdateIn(
            ts=BASE_TS + timedelta(hours=1), values={"v": 7}
        ),
    )
    store.delete_one.assert_awaited_once()
    assert store.insert_one.await_count == 2

    await record_overrides.write_overrides(
        session,
        writer,
        locator=record_write.RecordLocator(
            table_id=TABLE_A, row_id=existing_record.row_id, ts=BASE_TS
        ),
        payload=OverrideWriteIn(values={"p": 99}, reason="校表"),
    )
    await record_overrides.clear_overrides(
        session,
        writer,
        locator=record_write.RecordLocator(
            table_id=TABLE_A, row_id=existing_record.row_id, ts=BASE_TS
        ),
        payload=OverrideClearIn(keys=["p"]),
    )
    assert store.save_one.await_count == 2

    existing_record.overrides_json = {"p": {"v": 88}}
    store.scan_oldest = AsyncMock(return_value=[existing_record])
    await record_overrides.clear_overrides_in_range(
        session,
        writer,
        table_id=TABLE_A,
        payload=OverrideBulkClearIn(column_keys=["p"]),
    )
    store.save_many.assert_awaited()

    dirty_rec = DatasetRecord(
        table_id=TABLE_A,
        ts=BASE_TS,
        row_id=uuid.uuid4(),
        values_json={"v": 6},
        computed_json={"d": 0},
        source="manual",
        created_at=BASE_TS,
        updated_at=BASE_TS,
    )
    store.scan_oldest = AsyncMock(return_value=[dirty_rec])
    store.save_many.reset_mock()
    outcome = await record_compute.recompute_range(
        session, scope, table_id=TABLE_A, window=RecordWindow(table_id=TABLE_A)
    )
    assert outcome.recomputed == 1
    assert dirty_rec.computed_json == {"d": 12}
    store.save_many.assert_awaited_once_with([dirty_rec])


async def test_container_probes_hooks_and_three_roles_wire_tdengine() -> None:
    """验证 TDengine 模式下容器隔离双池、探针、关停钩子与三角色会话装配。"""
    settings = _tdengine_settings()
    container = build_container(settings)
    worker_container = build_container(
        settings.model_copy(update={"app_role": ROLE_WORKER})
    )
    publisher_container = build_container(
        settings.model_copy(update={"app_role": ROLE_PUBLISHER})
    )
    try:
        assert container.history_database is None
        assert container.history_tdengine_client is not None
        assert container.timeseries_client is not None
        assert (
            container.history_tdengine_client is not container.timeseries_client
        )
        assert isinstance(container.history, TdengineHistorySource)
        assert isinstance(container.dataset_record_store, TdengineRecordStore)
        assert container.state_database is not None

        assert [probe.name for probe in _probes(container)] == [
            "postgres",
            "timeseries",
        ]
        hook_names = [
            hook.name
            for hook in sorted(
                _hooks(container), key=lambda hook: hook.shutdown_order
            )
            if hook.shutdown is not None
        ]
        assert "history_database" not in hook_names
        assert "history_tdengine_client" in hook_names
        assert "timeseries_client" in hook_names

        sessions = container.dataset_sessions()
        assert sessions.record_store is container.dataset_record_store
        assert get_record_sessions(container) == sessions

        assert build_dataset_collector(worker_container) is not None
        assert build_dataset_retention(worker_container) is not None
        assert build_runtime(publisher_container) is not None

        fake_session = MagicMock(spec=AsyncSession)
        fake_session.info = {}

        @asynccontextmanager
        async def fake_db_session() -> AsyncIterator[AsyncSession]:
            """产出模拟关系会话。"""
            yield fake_session

        object.__setattr__(container.database, "session", fake_db_session)
        object.__setattr__(
            container.database, "ping", AsyncMock(return_value=True)
        )
        object.__setattr__(
            container.ac_source, "ping", AsyncMock(return_value=True)
        )
        object.__setattr__(
            worker_container.database, "ping", AsyncMock(return_value=True)
        )
        object.__setattr__(
            worker_container.stream, "ping", AsyncMock(return_value=True)
        )
        object.__setattr__(
            container.timeseries_client, "ping", AsyncMock(return_value=False)
        )
        assert worker_container.timeseries_client is not None
        object.__setattr__(
            worker_container.timeseries_client,
            "ping",
            AsyncMock(return_value=False),
        )

        async for tx_session in _request_transaction(container):
            assert record_store_of(tx_session) is container.dataset_record_store

        await _selfcheck(container)
        await worker_selfcheck(worker_container)
    finally:
        await container.close()
        await worker_container.close()
        await publisher_container.close()

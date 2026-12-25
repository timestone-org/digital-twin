"""验证空调开机与关机分片消费循环在收尾或失败落库异常时的不确认与重放契约。"""

import asyncio
import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, cast

import pytest
from sqlalchemy import literal, select
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from lib.db import Database
from lib.stream import StreamEntry, StreamLike
from platform_server.apps.hvac.models import AcDispatch
from platform_server.apps.hvac.models.base import Base as HvacBase
from platform_server.apps.hvac.services import (
    ac_dispatch,
    ac_shutdown_worker,
    ac_startup_worker,
)
from platform_server.apps.hvac.services.ac_shutdown_extract import (
    ShutdownExtractionContext,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownExtractionRules,
)
from platform_server.apps.hvac.services.ac_shutdown_worker import (
    ShutdownShardConsumer,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_extract import (
    SHARD_RUN_EXTRACTED,
    ExtractionContext,
    ShardRun,
)
from platform_server.apps.hvac.services.ac_startup_queue import ShardMessage
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_worker import (
    ConsumerOptions,
    ShardConsumer,
)
from unit.test_ac_startup_worker import (
    BATCH_ID,
    ROOM_ID,
    TARGET,
    TRACEPARENT,
    FakeDatabase,
    FakeStream,
)


@asynccontextmanager
async def _dispatch_sqlite() -> AsyncIterator[Any]:
    """创建包含 hvac_dispatches 表的内存 SQLite 异步会话工厂。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"platform": None}},
    )
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: HvacBase.metadata.create_all(
                sync_conn, tables=[AcDispatch.__table__]
            )
        )
    maker = async_sessionmaker(engine, expire_on_commit=False)

    class _SqliteDb:
        """内存 SQLite 异步会话包装器。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            """打开自动提交的 SQLite 会话。"""
            async with maker() as session, session.begin():
                yield session

    try:
        yield _SqliteDb()
    finally:
        await engine.dispose()


def _build_worker(
    stream: FakeStream,
    *,
    is_shutdown: bool,
    database: object | None = None,
    shard_timeout_s: float = 5.0,
) -> ShardConsumer | ShutdownShardConsumer:
    """按类型构造开机或关机分片消费者实例。

    Args: stream, is_shutdown, database, shard_timeout_s。
    """
    options = ConsumerOptions(
        target=TARGET,
        prefetch=4,
        block_ms=10,
        claim_idle_ms=10,
        shard_timeout_s=shard_timeout_s,
    )
    db = cast(Database, database or FakeDatabase())
    if is_shutdown:
        return ShutdownShardConsumer(
            database=db,
            stream=cast(StreamLike, stream),
            context=ShutdownExtractionContext(
                reader=cast(AcSourceReader, object()),
                rules=ShutdownExtractionRules(),
                max_rows=10,
            ),
            options=options,
        )
    return ShardConsumer(
        database=db,
        stream=cast(StreamLike, stream),
        context=ExtractionContext(
            reader=cast(AcSourceReader, object()),
            rules=ExtractionRules(),
            max_rows=1,
        ),
        options=options,
    )


def _worker_entry(
    entry_id: str,
    *,
    dispatch_id: uuid.UUID | None = None,
) -> StreamEntry:
    """构造可带投递标识的分片消息条目。Args: entry_id, dispatch_id。"""
    return StreamEntry(
        entry_id=entry_id,
        fields=ShardMessage(
            batch_id=BATCH_ID,
            room_id=ROOM_ID,
            month="2026-08",
            traceparent=TRACEPARENT,
            dispatch_id=dispatch_id,
        ).to_fields(),
    )


async def _noop_finalize(_session: object, _batch_id: uuid.UUID) -> None:
    """空操作批次收尾替身。Args: _session, _batch_id。"""


@pytest.mark.parametrize(
    "is_shutdown", [False, True], ids=["startup", "shutdown"]
)
@pytest.mark.parametrize(
    "is_timeout", [False, True], ids=["exception", "timeout"]
)
async def test_unrecorded_failure_does_not_ack_or_finalize(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    is_shutdown: bool,
    is_timeout: bool,
) -> None:
    """验证开机与关机分片失败状态未能落库时不收尾、不确认并可重放恢复。

    Args: monkeypatch, caplog, is_shutdown, is_timeout。
    """
    fail_attempts = 0
    finalized = 0

    async def broken_run(
        _database: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟分片抽取超时或抛出异常。Args: _database, _context, _message。"""
        if is_timeout:
            await asyncio.sleep(1.0)
        raise RuntimeError("外部数据源不可用")

    async def flaky_fail(
        _session: object, _message: ShardMessage, *, reason: str
    ) -> None:
        """模拟首次记录失败异常、第二次成功。

        Args: _session, _message, reason。
        """
        nonlocal fail_attempts
        del reason
        fail_attempts += 1
        if fail_attempts == 1:
            raise RuntimeError("lock timeout")

    async def record_finalize(_session: object, _batch_id: uuid.UUID) -> None:
        """记录批次收尾调用次数。Args: _session, _batch_id。"""
        nonlocal finalized
        finalized += 1

    module = ac_shutdown_worker if is_shutdown else ac_startup_worker
    run_attr = "run_shutdown_shard" if is_shutdown else "run_shard"
    fail_attr = "fail_shutdown_shard" if is_shutdown else "fail_shard"
    fin_attr = (
        "finalize_shutdown_if_complete"
        if is_shutdown
        else "finalize_if_complete"
    )
    event_name = (
        "ac_shutdown_shard_failure_unrecorded"
        if is_shutdown
        else "ac_startup_shard_failure_unrecorded"
    )
    monkeypatch.setattr(module, run_attr, broken_run)
    monkeypatch.setattr(module, fail_attr, flaky_fail)
    monkeypatch.setattr(module, fin_attr, record_finalize)
    stream = FakeStream(
        batches=[[_worker_entry("1-0")], [_worker_entry("1-0")]]
    )
    consumer = _build_worker(
        stream,
        is_shutdown=is_shutdown,
        shard_timeout_s=0.01 if is_timeout else 5.0,
    )

    with caplog.at_level(logging.ERROR):
        await consumer._tick()
    assert stream.acked == []
    assert finalized == 0
    assert any(event_name in record.getMessage() for record in caplog.records)

    await consumer._tick()
    assert fail_attempts == 2
    assert finalized == 1
    assert stream.acked == ["1-0"]


async def test_shutdown_finalize_failure_does_not_ack_and_allows_replay(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """验证关机收尾失败时不确认消息，重放成功后再确认。

    Args: monkeypatch, caplog。
    """
    attempts = 0

    async def fake_run(
        _database: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟关机分片抽取成功。Args: _database, _context, _message。"""
        return ShardRun(outcome=SHARD_RUN_EXTRACTED, episode_count=1)

    async def flaky_finalize(_session: object, _batch_id: uuid.UUID) -> None:
        """模拟首次收尾失败、第二次成功。Args: _session, _batch_id。"""
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("transient db error during finalize")

    monkeypatch.setattr(ac_shutdown_worker, "run_shutdown_shard", fake_run)
    monkeypatch.setattr(
        ac_shutdown_worker, "finalize_shutdown_if_complete", flaky_finalize
    )
    stream = FakeStream(
        batches=[[_worker_entry("1-0")], [_worker_entry("1-0")]]
    )
    consumer = _build_worker(stream, is_shutdown=True)

    with caplog.at_level(logging.ERROR):
        await consumer._tick()
    assert stream.acked == []
    assert any(
        "ac_shutdown_batch_finalize_failed" in record.getMessage()
        for record in caplog.records
    )

    await consumer._tick()
    assert attempts == 2
    assert stream.acked == ["1-0"]


@pytest.mark.parametrize(
    "is_shutdown", [False, True], ids=["startup", "shutdown"]
)
async def test_unrecorded_failure_keeps_dispatch_incomplete_and_releases_lease(
    monkeypatch: pytest.MonkeyPatch, is_shutdown: bool
) -> None:
    """验证带持久投递标识的分片失败落库异常时不标记完成且释放执行租约。

    Args: monkeypatch, is_shutdown。
    """
    dispatch_id = uuid.UUID("44444444-4444-4444-4444-444444444444")
    fail_attempts = 0

    async def broken_run(
        _database: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟抽取抛出异常。Args: _database, _context, _message。"""
        raise RuntimeError("external source unavailable")

    async def flaky_fail(
        _session: object, _message: ShardMessage, *, reason: str
    ) -> None:
        """模拟首次记录失败异常、第二次成功。

        Args: _session, _message, reason。
        """
        nonlocal fail_attempts
        del reason
        fail_attempts += 1
        if fail_attempts == 1:
            raise RuntimeError("db lock timeout")

    async def always_pending(_message: object, _session: object) -> bool:
        """模拟分片处于待处理状态。Args: _message, _session。"""
        return True

    module = ac_shutdown_worker if is_shutdown else ac_startup_worker
    monkeypatch.setattr(
        module,
        "run_shutdown_shard" if is_shutdown else "run_shard",
        broken_run,
    )
    monkeypatch.setattr(
        module,
        "fail_shutdown_shard" if is_shutdown else "fail_shard",
        flaky_fail,
    )
    monkeypatch.setattr(
        module,
        (
            "finalize_shutdown_if_complete"
            if is_shutdown
            else "finalize_if_complete"
        ),
        _noop_finalize,
    )
    monkeypatch.setattr(module, "_is_pending", always_pending)
    now = datetime(2026, 6, 1, 12, 0)  # noqa: DTZ001
    monkeypatch.setattr(
        ac_dispatch.ac_dispatch,
        "clock_now_expr",
        lambda _session: literal(now),
    )

    kind = ac_dispatch.SHUTDOWN_SHARD if is_shutdown else ac_dispatch.SHARD
    async with _dispatch_sqlite() as db:
        dispatched = _worker_entry("1-0", dispatch_id=dispatch_id)
        async with db.session() as session:
            ac_dispatch.stage_dispatch(
                session, dispatch_id, kind, dict(dispatched.fields)
            )
        stream = FakeStream(batches=[[dispatched], [dispatched]])
        consumer = _build_worker(stream, is_shutdown=is_shutdown, database=db)

        await consumer._tick()
        assert stream.acked == []
        async with db.session() as session:
            row = await session.scalar(
                select(AcDispatch).where(AcDispatch.id == dispatch_id)
            )
            assert row is not None
            assert row.completed_at is None
            assert row.execution_token is None
            assert row.execution_until is None

        await consumer._tick()
        assert fail_attempts == 2
        assert stream.acked == ["1-0"]
        async with db.session() as session:
            row = await session.scalar(
                select(AcDispatch).where(AcDispatch.id == dispatch_id)
            )
            assert row is not None
            assert row.completed_at is not None


async def test_dispatch_release_failure_does_not_crash_consumer(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """验证释放未完成执行租约本身报错时仅记告警而不中断消费循环。

    Args: monkeypatch, caplog。
    """
    dispatch_id = uuid.UUID("55555555-5555-5555-5555-555555555555")

    async def broken_run(
        _database: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟抽取失败。Args: _database, _context, _message。"""
        raise RuntimeError("source error")

    async def broken_fail(
        _session: object, _message: ShardMessage, *, reason: str
    ) -> None:
        """模拟失败落库异常。Args: _session, _message, reason。"""
        del reason
        raise RuntimeError("db error")

    async def always_pending(_message: object, _session: object) -> bool:
        """模拟分片处于待处理状态。Args: _message, _session。"""
        return True

    async def broken_release(*_args: Any, **_kwargs: Any) -> bool:
        """模拟释放租约时数据库不可用。Args: _args, _kwargs。"""
        raise RuntimeError("release db down")

    monkeypatch.setattr(ac_shutdown_worker, "run_shutdown_shard", broken_run)
    monkeypatch.setattr(ac_shutdown_worker, "fail_shutdown_shard", broken_fail)
    monkeypatch.setattr(ac_shutdown_worker, "_is_pending", always_pending)
    now = datetime(2026, 6, 1, 12, 0)  # noqa: DTZ001
    monkeypatch.setattr(
        ac_dispatch.ac_dispatch,
        "clock_now_expr",
        lambda _session: literal(now),
    )
    monkeypatch.setattr(
        ac_dispatch.ac_dispatch,
        "release_execution",
        broken_release,
        raising=False,
    )

    async with _dispatch_sqlite() as db:
        first_entry = _worker_entry("1-0", dispatch_id=dispatch_id)
        async with db.session() as session:
            ac_dispatch.stage_dispatch(
                session,
                dispatch_id,
                ac_dispatch.SHUTDOWN_SHARD,
                dict(first_entry.fields),
            )
        stream = FakeStream(batches=[[first_entry]])
        consumer = _build_worker(stream, is_shutdown=True, database=db)

        with caplog.at_level(logging.WARNING):
            await consumer._tick()
        assert stream.acked == []
        assert any(
            "ac_dispatch_execution_release_failed" in record.getMessage()
            for record in caplog.records
        )

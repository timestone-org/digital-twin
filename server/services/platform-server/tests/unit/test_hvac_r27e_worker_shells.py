"""验证 R27e 共享开关机分片消费循环与历史预测补全外壳的契约。"""

import asyncio
import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from lib.errors import DependencyUnavailable
from lib.logging import current_log_context
from lib.stream import StreamEntry, StreamLike
from platform_server.apps.hvac.crud import (
    ac_shutdown_backfill_crud,
    ac_startup_backfill_crud,
    ac_startup_episode_crud,
    ac_startup_prediction_crud,
)
from platform_server.apps.hvac.models import (
    AcShutdownPredictionBackfill,
    AcStartupEpisode,
    AcStartupPredictionBackfill,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.services import (
    _prediction_backfill_base,
    ac_shutdown_worker,
    ac_startup_worker,
)
from platform_server.apps.hvac.services import (
    ac_room_model_timeline as startup_timeline,
)
from platform_server.apps.hvac.services import (
    ac_shutdown_prediction_backfill as shutdown_backfill,
)
from platform_server.apps.hvac.services import (
    ac_startup_prediction_backfill as startup_backfill,
)
from platform_server.apps.hvac.services import (
    ac_startup_prediction_recorder as startup_recorder,
)
from platform_server.apps.hvac.services._prediction_backfill_base import (
    CHUNK_SIZE,
    MAX_ERROR,
)
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    snapshot_bindings,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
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
    SHARD_RUN_ORPHANED,
    SHARD_RUN_SKIPPED,
    ExtractionContext,
    ShardRun,
)
from platform_server.apps.hvac.services.ac_startup_queue import ShardMessage
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_worker import (
    ConsumerOptions,
    ShardConsumer,
)
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    WorkflowTargets,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_FAILED,
    BACKFILL_STATUS_QUEUED,
    BACKFILL_STATUS_SUCCEEDED,
    OUTCOME_USABLE,
    PREDICTION_SOURCE_BACKFILLED,
)
from platform_server.apps.modeling.operators.hvac_source import STARTUP_TARGET
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)
from unit.source_fakes import FakeAcSource
from unit.test_ac_startup_worker import (
    BATCH_ID,
    ROOM_ID,
    TARGET,
    TRACE_ID,
    TRACEPARENT,
    FakeDatabase,
    FakeStream,
)

BASE = datetime(2026, 6, 1, 8, 0, tzinfo=UTC)  # 固定测试基准时刻
TZ = "Asia/Shanghai"  # 固定业务时区
MODEL_A = uuid.UUID("0198e200-0000-7000-8000-000000000011")  # 测试模型 A
VER_A = uuid.UUID("0198e200-0000-7000-8000-000000000101")  # 测试版本 A


class _StubSessions:
    """复用固定异步会话对象的会话工厂替身。"""

    def __init__(self, current: AsyncSession) -> None:
        """初始化会话工厂替身。Args: current。"""
        self._current = current

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """产出预设异步会话。"""
        yield self._current


def _room_config() -> RoomConfiguration:
    """构造双机组测试房间配置。"""
    rules = ExtractionRules()
    band = {
        METRIC_WORKSHOP_TEMP: MetricBand(Decimal(18), Decimal(25)),
        METRIC_WORKSHOP_HUMIDITY: MetricBand(Decimal(40), Decimal(65)),
    }
    units = tuple(
        BoundUnit(RoomUnit(serial, band), f"KT_{serial}")
        for serial in ("K01", "K02")
    )
    return RoomConfiguration(
        units=units,
        members=("K01", "K02"),
        timezone=TZ,
        rules_fingerprint=rules.fingerprint(),
        rules=rules,
    )


def _frozen(
    version_id: uuid.UUID,
    *,
    target_key: str = STARTUP_TARGET,
    columns: tuple[str, ...] = ("worst_temp_over",),
) -> FrozenRegression:
    """构造测试用冻结回归版本。Args: version_id, target_key, columns。"""
    return FrozenRegression(
        id=version_id,
        name="流程",
        version=1,
        target_key=target_key,
        columns=columns,
        serving={},
        artifact=None,
        pipeline_id=uuid.uuid4(),
        evaluation_mae=1.0,
        evaluation_rmse=1.5,
        created_at=BASE,
        run_id=uuid.uuid4(),
    )


def _shard_entry(entry_id: str, month: str = "2026-08") -> StreamEntry:
    """构造标准分片流消息条目。Args: entry_id, month。"""
    return StreamEntry(
        entry_id=entry_id,
        fields=ShardMessage(
            batch_id=BATCH_ID,
            room_id=ROOM_ID,
            month=month,
            traceparent=TRACEPARENT,
        ).to_fields(),
    )


def _shutdown_consumer(
    stream: FakeStream, *, shard_timeout_s: float = 5.0
) -> ShutdownShardConsumer:
    """构造关机分片消费者实例。Args: stream, shard_timeout_s。"""
    return ShutdownShardConsumer(
        database=cast(Database, FakeDatabase()),
        stream=cast(StreamLike, stream),
        context=ShutdownExtractionContext(
            reader=cast(AcSourceReader, object()),
            rules=ShutdownExtractionRules(),
            max_rows=10,
        ),
        options=ConsumerOptions(
            target=TARGET,
            prefetch=4,
            block_ms=10,
            claim_idle_ms=10,
            shard_timeout_s=shard_timeout_s,
        ),
    )


async def test_is_shard_pending_delegates_for_startup_and_shutdown() -> None:
    """验证开关机分片待处理判定按标量结果返回布尔值。"""
    message = ShardMessage(
        batch_id=BATCH_ID,
        room_id=ROOM_ID,
        month="2026-08",
        traceparent=TRACEPARENT,
    )
    session = AsyncMock(spec=AsyncSession)
    session.scalar = AsyncMock(
        side_effect=[uuid.uuid4(), None, uuid.uuid4(), None]
    )
    assert await ac_startup_worker._is_pending(message, session) is True
    assert await ac_startup_worker._is_pending(message, session) is False
    assert await ac_shutdown_worker._is_pending(message, session) is True
    assert await ac_shutdown_worker._is_pending(message, session) is False


async def test_shutdown_consumer_run_outcomes_logging_and_stop(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """验证关机分片消费循环的启动、三类结果日志、不可解析、拉取异常与排空超时。

    Args: monkeypatch, caplog。
    """
    outcomes = [
        ShardRun(outcome=SHARD_RUN_EXTRACTED, episode_count=3),
        ShardRun(outcome=SHARD_RUN_SKIPPED, reason="已停止"),
        ShardRun(outcome=SHARD_RUN_ORPHANED, reason="无批次"),
    ]
    traces: list[str | None] = []

    async def fake_run(
        _db: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """按序返回预设分片结果并记录链路标识。

        Args: _db, _context, _message。
        """
        traces.append(current_log_context().trace_id)
        return outcomes.pop(0)

    monkeypatch.setattr(ac_shutdown_worker, "run_shutdown_shard", fake_run)
    monkeypatch.setattr(
        ac_shutdown_worker,
        "finalize_shutdown_if_complete",
        AsyncMock(return_value=None),
    )

    stream = FakeStream(
        batches=[
            [
                _shard_entry("1-0"),
                _shard_entry("2-0"),
                _shard_entry("3-0"),
                StreamEntry(entry_id="4-0", fields={"envelope_version": "9"}),
            ]
        ]
    )
    consumer = _shutdown_consumer(stream)
    stream.on_empty = consumer.stop

    with caplog.at_level(logging.INFO):
        await consumer.run()

    events = [record.getMessage() for record in caplog.records]
    assert "ac_shutdown_worker_started" in events
    assert "ac_shutdown_shard_done" in events
    assert "ac_shutdown_shard_skipped" in events
    assert "ac_shutdown_shard_orphaned" in events
    assert "ac_shutdown_message_unreadable" in events
    assert stream.acked == ["1-0", "2-0", "3-0", "4-0"]
    assert traces == [TRACE_ID, TRACE_ID, TRACE_ID]

    outage_stream = FakeStream(failure=DependencyUnavailable("队列不可用"))
    outage_consumer = _shutdown_consumer(outage_stream)
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        await outage_consumer._tick()
    assert any(
        "ac_shutdown_worker_fetch_failed" in record.getMessage()
        for record in caplog.records
    )

    outage_consumer._idle.clear()
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        await outage_consumer.drain(0.01)
    assert any(
        "ac_shutdown_worker_drain_timeout" in record.getMessage()
        for record in caplog.records
    )


async def test_shutdown_consumer_error_timeout_cancel_and_claim(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """验证关机分片异常日志、超时失败落库、取消透传与滞留认领优先。

    Args: monkeypatch, caplog。
    """
    reasons: list[str] = []

    async def fail_record(
        _session: object, _message: ShardMessage, *, reason: str
    ) -> None:
        """记录关机分片失败原因。Args: _session, _message, reason。"""
        reasons.append(reason)

    async def boom(
        _db: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟执行抛出异常。Args: _db, _context, _message。"""
        raise RuntimeError("")

    async def slow(
        _db: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟执行超时。Args: _db, _context, _message。"""
        await asyncio.sleep(1.0)
        return ShardRun(outcome=SHARD_RUN_EXTRACTED, episode_count=0)

    async def cancelled(
        _db: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟执行被取消。Args: _db, _context, _message。"""
        raise asyncio.CancelledError

    monkeypatch.setattr(ac_shutdown_worker, "fail_shutdown_shard", fail_record)
    monkeypatch.setattr(
        ac_shutdown_worker,
        "finalize_shutdown_if_complete",
        AsyncMock(return_value=None),
    )

    monkeypatch.setattr(ac_shutdown_worker, "run_shutdown_shard", boom)
    stream = FakeStream(
        batches=[[_shard_entry("2-0")]], claims=[[_shard_entry("1-0")]]
    )
    with caplog.at_level(logging.ERROR):
        await _shutdown_consumer(stream)._tick()
    assert stream.acked == ["1-0"]
    assert reasons == ["RuntimeError"]
    assert any(
        "ac_shutdown_shard_error" in record.getMessage()
        for record in caplog.records
    )

    monkeypatch.setattr(ac_shutdown_worker, "run_shutdown_shard", slow)
    stream_to = FakeStream(batches=[[_shard_entry("3-0")]])
    await _shutdown_consumer(stream_to, shard_timeout_s=0.01)._tick()
    assert "关机分片抽取超过" in reasons[-1]
    assert stream_to.acked == ["3-0"]

    monkeypatch.setattr(ac_shutdown_worker, "run_shutdown_shard", cancelled)
    stream_cancel = FakeStream(batches=[[_shard_entry("4-0")]])
    consumer_cancel = _shutdown_consumer(stream_cancel)
    with pytest.raises(asyncio.CancelledError):
        await consumer_cancel._tick()
    assert stream_cancel.acked == []
    assert consumer_cancel._idle.is_set() is True


async def test_startup_consumer_drain_timeout_logs_exact_event(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证开机分片消费者排空超时记录既有事件字面量。Args: caplog。"""
    consumer = ShardConsumer(
        database=cast(Database, FakeDatabase()),
        stream=cast(StreamLike, FakeStream()),
        context=ExtractionContext(
            reader=cast(AcSourceReader, object()),
            rules=ExtractionRules(),
            max_rows=1,
        ),
        options=ConsumerOptions(
            target=TARGET,
            prefetch=1,
            block_ms=10,
            claim_idle_ms=10,
            shard_timeout_s=1.0,
        ),
    )
    consumer._idle.clear()
    with caplog.at_level(logging.WARNING):
        await consumer.drain(0.01)
    assert any(
        "ac_startup_worker_drain_timeout" in record.getMessage()
        for record in caplog.records
    )


@pytest.mark.parametrize(
    "is_shutdown", [False, True], ids=["startup", "shutdown"]
)
async def test_shard_consumers_expose_run_one_for_both_modes(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    is_shutdown: bool,
) -> None:
    """验证开机与关机分片消费者均直接提供 _run_one 并记录对应结果事件。

    Args: monkeypatch, caplog, is_shutdown。
    """
    message = ShardMessage(
        batch_id=BATCH_ID,
        room_id=ROOM_ID,
        month="2026-08",
        traceparent=TRACEPARENT,
    )
    run_mock = AsyncMock(
        return_value=ShardRun(outcome=SHARD_RUN_EXTRACTED, episode_count=2)
    )
    consumer: ShardConsumer | ShutdownShardConsumer
    if is_shutdown:
        monkeypatch.setattr(ac_shutdown_worker, "run_shutdown_shard", run_mock)
        consumer = _shutdown_consumer(FakeStream())
        expected_event = "ac_shutdown_shard_done"
    else:
        monkeypatch.setattr(ac_startup_worker, "run_shard", run_mock)
        consumer = ShardConsumer(
            database=cast(Database, FakeDatabase()),
            stream=cast(StreamLike, FakeStream()),
            context=ExtractionContext(
                reader=cast(AcSourceReader, object()),
                rules=ExtractionRules(),
                max_rows=1,
            ),
            options=ConsumerOptions(
                target=TARGET,
                prefetch=1,
                block_ms=10,
                claim_idle_ms=10,
                shard_timeout_s=1.0,
            ),
        )
        expected_event = "ac_startup_shard_done"

    with caplog.at_level(logging.INFO):
        await consumer._run_one(message)
    run_mock.assert_awaited_once()
    assert any(expected_event in rec.getMessage() for rec in caplog.records)


async def test_backfill_edge_cases_chunks_missing_jobs_and_cancel(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """验证补全任务多分块、并发跳过、缺失任务、超长错误截断与取消传播。

    Args: monkeypatch, caplog。
    """
    session = AsyncMock(spec=AsyncSession)
    sessions = cast(Sessions, _StubSessions(session))
    reader = AcSourceReader(source=FakeAcSource(), timezone=TZ)
    inference = cast(WorkflowInference, object())
    job = AcStartupPredictionBackfill(
        id=uuid.uuid4(),
        room_id=ROOM_ID,
        batch_id=BATCH_ID,
        status=BACKFILL_STATUS_QUEUED,
        should_recompute_backfilled=False,
        total_count=0,
        processed_count=0,
        predicted_count=0,
        unavailable_count=0,
        skipped_count=0,
        requested_by="alice",
    )
    monkeypatch.setattr(
        ac_startup_backfill_crud, "get", AsyncMock(return_value=None)
    )
    assert (
        await startup_backfill.run_backfill_job(
            sessions, reader, inference, job.id
        )
        is None
    )

    episodes = [
        AcStartupEpisode(
            id=uuid.uuid4(),
            batch_id=BATCH_ID,
            room_id=ROOM_ID,
            started_at=BASE + timedelta(minutes=index),
            running_set=["K01"],
            duration_minutes=10,
            outcome=OUTCOME_USABLE,
            readings={},
        )
        for index in range(CHUNK_SIZE + 2)
    ]
    active = startup_timeline.ActiveStartupModel(
        model_id=MODEL_A,
        targets=WorkflowTargets(
            configuration=_room_config(),
            targets={(startup_timeline.STARTUP_KIND, ()): _frozen(VER_A)},
        ),
        bindings_snapshot=snapshot_bindings({(): VER_A}),
    )
    first_key = startup_recorder.episode_key(episodes[0])
    second_key = startup_recorder.episode_key(episodes[1])
    scored = {
        first_key: startup_recorder.ResolvedPrediction(
            12.0, MODEL_A, VER_A, PREDICTION_SOURCE_BACKFILLED, BASE, True
        ),
        second_key: startup_recorder.ResolvedPrediction(
            13.0, MODEL_A, VER_A, PREDICTION_SOURCE_BACKFILLED, BASE, True
        ),
    }
    upsert_mock = AsyncMock()
    chunk_sizes: list[int] = []

    async def fake_score(
        *,
        reader: AcSourceReader,
        inference: WorkflowInference,
        active: startup_timeline.ActiveStartupModel,
        episodes: tuple[AcStartupEpisode, ...],
    ) -> dict[
        tuple[datetime, tuple[str, ...]], startup_recorder.ResolvedPrediction
    ]:
        """统计分块长度并返回首块两条预测。

        Args: reader, inference, active, episodes。
        """
        del reader, inference, active
        chunk_sizes.append(len(episodes))
        return scored if len(chunk_sizes) == 1 else {}

    monkeypatch.setattr(
        ac_startup_backfill_crud, "get", AsyncMock(return_value=job)
    )
    monkeypatch.setattr(
        startup_backfill,
        "resolve_active_startup_model",
        AsyncMock(return_value=active),
    )
    monkeypatch.setattr(
        ac_startup_episode_crud,
        "list_by_batch",
        AsyncMock(return_value=episodes),
    )
    monkeypatch.setattr(
        startup_backfill, "score_with_active_versions", fake_score
    )
    monkeypatch.setattr(
        ac_startup_backfill_crud,
        "update_episode_prediction",
        AsyncMock(side_effect=[1, 0]),
    )
    monkeypatch.setattr(ac_startup_prediction_crud, "upsert_many", upsert_mock)

    finished = await startup_backfill.run_backfill_job(
        sessions, reader, inference, job.id
    )
    assert finished is not None
    assert finished.status == BACKFILL_STATUS_SUCCEEDED
    assert chunk_sizes == [CHUNK_SIZE, 2]
    assert (
        finished.processed_count,
        finished.predicted_count,
        finished.skipped_count,
        finished.unavailable_count,
    ) == (CHUNK_SIZE + 2, 1, 1, CHUNK_SIZE)
    assert upsert_mock.await_count == 1

    monkeypatch.setattr(
        ac_startup_backfill_crud,
        "get",
        AsyncMock(side_effect=[job, None, None, None]),
    )
    assert (
        await startup_backfill.run_backfill_job(
            sessions, reader, inference, job.id
        )
        is None
    )

    monkeypatch.setattr(
        ac_startup_backfill_crud, "get", AsyncMock(return_value=job)
    )
    monkeypatch.setattr(
        startup_backfill,
        "resolve_active_startup_model",
        AsyncMock(side_effect=RuntimeError("X" * (MAX_ERROR + 50))),
    )
    with caplog.at_level(logging.ERROR):
        failed = await startup_backfill.run_backfill_job(
            sessions, reader, inference, job.id
        )
    assert failed is not None
    assert failed.status == BACKFILL_STATUS_FAILED
    assert len(failed.error or "") == MAX_ERROR
    assert any(
        "ac_startup_backfill_failed" in record.getMessage()
        for record in caplog.records
    )

    monkeypatch.setattr(
        ac_startup_backfill_crud,
        "get",
        AsyncMock(side_effect=[job, None]),
    )
    assert (
        await startup_backfill.run_backfill_job(
            sessions, reader, inference, job.id
        )
        is None
    )

    monkeypatch.setattr(
        ac_startup_backfill_crud, "get", AsyncMock(return_value=job)
    )
    monkeypatch.setattr(
        startup_backfill,
        "resolve_active_startup_model",
        AsyncMock(side_effect=asyncio.CancelledError),
    )
    with pytest.raises(asyncio.CancelledError):
        await startup_backfill.run_backfill_job(
            sessions, reader, inference, job.id
        )


@pytest.mark.parametrize(
    "is_shutdown", [False, True], ids=["startup", "shutdown"]
)
async def test_backfill_workers_run_loop_seed_failure_tick_error_and_drain(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    is_shutdown: bool,
) -> None:
    """验证开关机补全 worker 的主循环、补基线失败、轮询异常与排空超时日志。

    Args: monkeypatch, caplog, is_shutdown。
    """
    sessions = cast(Sessions, _StubSessions(AsyncMock(spec=AsyncSession)))
    inference = cast(WorkflowInference, object())
    worker: (
        startup_backfill.AcPredictionBackfillWorker
        | shutdown_backfill.AcShutdownPredictionBackfillWorker
    )
    if is_shutdown:
        worker = shutdown_backfill.AcShutdownPredictionBackfillWorker(
            sessions=sessions, timezone=TZ, inference=inference
        )
        mod = shutdown_backfill
        crud = ac_shutdown_backfill_crud
        seed_attr = "seed_missing_shutdown_room_histories"
        run_attr = "run_shutdown_backfill_job"
        seed_fail_event = "ac_room_shutdown_model_history_seed_failed"
        tick_fail_event = "ac_shutdown_backfill_tick_failed"
        drain_event = "ac_shutdown_backfill_drain_timeout"
        job = AcShutdownPredictionBackfill(
            id=uuid.uuid4(),
            room_id=ROOM_ID,
            batch_id=BATCH_ID,
            status=BACKFILL_STATUS_QUEUED,
            should_recompute_backfilled=False,
            requested_by="alice",
            traceparent=TRACEPARENT,
        )
    else:
        worker = startup_backfill.AcPredictionBackfillWorker(
            sessions=sessions,
            reader=AcSourceReader(source=FakeAcSource(), timezone=TZ),
            inference=inference,
        )
        mod = startup_backfill
        crud = ac_startup_backfill_crud
        seed_attr = "seed_missing_room_histories"
        run_attr = "run_backfill_job"
        seed_fail_event = "ac_room_model_history_seed_failed"
        tick_fail_event = "ac_startup_backfill_tick_failed"
        drain_event = "ac_startup_backfill_drain_timeout"
        job = AcStartupPredictionBackfill(
            id=uuid.uuid4(),
            room_id=ROOM_ID,
            batch_id=BATCH_ID,
            status=BACKFILL_STATUS_QUEUED,
            should_recompute_backfilled=False,
            requested_by="alice",
            traceparent=TRACEPARENT,
        )

    monkeypatch.setattr(
        mod, seed_attr, AsyncMock(side_effect=RuntimeError("seed fail"))
    )
    with caplog.at_level(logging.WARNING):
        await worker._seed_histories()
    assert any(seed_fail_event in rec.getMessage() for rec in caplog.records)

    monkeypatch.setattr(
        crud, "claim_next", AsyncMock(side_effect=RuntimeError("db down"))
    )
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        assert await worker._tick() is False
    assert any(tick_fail_event in rec.getMessage() for rec in caplog.records)
    assert worker._idle.is_set() is True

    worker._idle.clear()
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        await worker.drain(0.01)
    assert any(drain_event in rec.getMessage() for rec in caplog.records)
    worker._idle.set()

    seen_traces: list[str | None] = []
    call_count = 0

    async def fake_run(*_args: object) -> None:
        """记录执行时的链路标识。Args: _args。"""
        seen_traces.append(current_log_context().trace_id)

    async def fake_claim(*_args: object, **_kwargs: object) -> object | None:
        """首拍返回任务，次拍空闲等待超时，第三拍停止循环。

        Args: _args, _kwargs。
        """
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            return job
        if call_count == 2:
            return None
        worker.stop()
        return None

    monkeypatch.setattr(_prediction_backfill_base, "POLL_SECONDS", 0.005)
    monkeypatch.setattr(mod, seed_attr, AsyncMock(return_value=0))
    monkeypatch.setattr(crud, "claim_next", fake_claim)
    monkeypatch.setattr(mod, run_attr, fake_run)
    await worker.run()
    assert seen_traces == [TRACE_ID]
    assert call_count == 3

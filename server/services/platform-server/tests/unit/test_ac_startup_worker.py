"""验证空调开机抽取消费循环的确认、链路恢复、容错与关停契约。"""

import asyncio
import logging
import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from lib.errors import DependencyUnavailable
from lib.logging import current_log_context
from lib.stream import StreamEntry, StreamGroup, StreamLike
from platform_server.apps.hvac.crud.ac_startup import ac_startup_batch_crud
from platform_server.apps.hvac.services import (
    ac_startup_service,
    ac_startup_worker,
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

TARGET = StreamGroup(stream="s", group="g", consumer="c")  # 测试消费组
TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"  # 测试链路标识
TRACEPARENT = f"00-{TRACE_ID}-00f067aa0ba902b7-01"  # 测试链路传播头
BATCH_ID = uuid.UUID("11111111-1111-1111-1111-111111111111")  # 测试批次 ID
ROOM_ID = uuid.UUID("22222222-2222-2222-2222-222222222222")  # 测试房间 ID


@dataclass
class FakeDatabase:
    """仅提供会话上下文的数据库替身。"""

    opened: int = 0

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """打开并记录一次数据库会话。"""
        self.opened += 1
        yield cast(AsyncSession, object())


@dataclass
class FakeStream:
    """按批回放消息并记录确认行为的流替身。"""

    batches: list[list[StreamEntry]] = field(
        default_factory=list[list[StreamEntry]]
    )
    claims: list[list[StreamEntry]] = field(
        default_factory=list[list[StreamEntry]]
    )
    acked: list[str] = field(default_factory=list[str])
    groups: list[str] = field(default_factory=list[str])
    reads: list[tuple[str, int, int]] = field(
        default_factory=list[tuple[str, int, int]]
    )
    failure: Exception | None = None
    on_empty: Callable[[], None] | None = None
    published: int = 0

    async def publish(self, stream: str, fields: dict[str, str]) -> str:
        """记录发布次数并返回模拟消息 ID。Args: stream, fields。"""
        self.published += 1
        return f"{stream}:{len(fields)}"

    async def ensure_group(self, target: StreamGroup) -> None:
        """记录确保存在的消费组。Args: target。"""
        self.groups.append(target.group)

    async def read_group(
        self, target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        """读取下一批模拟消息或触发预设异常。Args: target, count, block_ms。"""
        self.reads.append((target.group, count, block_ms))
        if self.failure is not None:
            raise self.failure
        if self.batches:
            return self.batches.pop(0)
        if self.on_empty is not None:
            self.on_empty()
        return []

    async def claim_stale(
        self, target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        """返回预设的待认领滞留消息。Args: target, min_idle_ms, count。"""
        self.reads.append((target.group, count, min_idle_ms))
        return self.claims.pop(0) if self.claims else []

    async def ack(self, target: StreamGroup, entry_id: str) -> None:
        """记录被确认的消息 ID。Args: target, entry_id。"""
        self.groups.append(target.group)
        self.acked.append(entry_id)

    async def close(self) -> None:
        """清空待回放消息。"""
        self.batches.clear()


def entry(entry_id: str, *, month: str = "2026-01") -> StreamEntry:
    """构造完整的分片消息条目。Args: entry_id, month。"""
    return StreamEntry(
        entry_id=entry_id,
        fields=ShardMessage(
            batch_id=BATCH_ID,
            room_id=ROOM_ID,
            month=month,
            traceparent=TRACEPARENT,
        ).to_fields(),
    )


def build_consumer(
    stream: FakeStream, *, shard_timeout_s: float = 5.0
) -> ShardConsumer:
    """构造使用替身依赖的分片消费者。Args: stream, shard_timeout_s。"""
    return ShardConsumer(
        database=cast(Database, FakeDatabase()),
        stream=cast(StreamLike, stream),
        context=ExtractionContext(
            reader=cast(AcSourceReader, object()),
            rules=ExtractionRules(),
            max_rows=1,
        ),
        options=ConsumerOptions(
            target=TARGET,
            prefetch=4,
            block_ms=10,
            claim_idle_ms=10,
            shard_timeout_s=shard_timeout_s,
        ),
    )


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """替换分片执行、失败记录与收尾钩子以收集调用。Args: monkeypatch。"""
    recorded: list[str] = []

    async def fake_run(
        _session: object, _context: object, message: ShardMessage
    ) -> ShardRun:
        """记录分片执行与当前链路 ID。Args: _session, _context, message。"""
        recorded.append(f"run:{message.month}:{current_log_context().trace_id}")
        return ShardRun(outcome=SHARD_RUN_EXTRACTED, episode_count=1)

    async def fake_fail(
        _session: object, message: ShardMessage, *, reason: str
    ) -> None:
        """记录分片失败。Args: _session, message, reason。"""
        recorded.append(f"fail:{message.month}:{reason[:4]}")

    async def fake_finalize(_session: object, _batch_id: uuid.UUID) -> None:
        """记录批次收尾。Args: _session, _batch_id。"""
        recorded.append("finalize")

    monkeypatch.setattr(ac_startup_worker, "run_shard", fake_run)
    monkeypatch.setattr(ac_startup_worker, "fail_shard", fake_fail)
    monkeypatch.setattr(
        ac_startup_worker, "finalize_if_complete", fake_finalize
    )
    return recorded


async def test_a_finished_message_is_acked(calls: list[str]) -> None:
    """验证分片处理完成后确认消息。Args: calls。"""
    stream = FakeStream(batches=[[entry("1-0")]])
    await build_consumer(stream)._tick()
    assert stream.acked == ["1-0"]
    assert calls == [f"run:2026-01:{TRACE_ID}", "finalize"]


async def test_the_trace_is_restored_from_the_envelope(
    calls: list[str],
) -> None:
    """验证消费端从消息信封恢复链路标识。Args: calls。"""
    await build_consumer(FakeStream(batches=[[entry("1-0")]]))._tick()
    assert calls[0].endswith(TRACE_ID)


async def test_a_skipped_shard_is_not_logged_as_done(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """验证跳过分片记录跳过事件并确认消息。Args: monkeypatch, caplog。"""

    async def skipping(
        _session: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟返回跳过结果。Args: _session, _context, _message。"""
        return ShardRun(outcome=SHARD_RUN_SKIPPED, reason="批次已不在跑")

    monkeypatch.setattr(ac_startup_worker, "run_shard", skipping)
    monkeypatch.setattr(ac_startup_worker, "finalize_if_complete", _no_finalize)
    stream = FakeStream(batches=[[entry("1-0")]])
    with caplog.at_level(logging.INFO):
        await build_consumer(stream)._tick()
    events = [record.getMessage() for record in caplog.records]
    assert "ac_startup_shard_done" not in events
    assert "ac_startup_shard_skipped" in events
    assert stream.acked == ["1-0"]


async def test_an_orphaned_shard_is_reported_and_dropped(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """验证孤立分片记录孤立事件并确认丢弃。Args: monkeypatch, caplog。"""

    async def orphaned(
        _session: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟返回孤立结果。Args: _session, _context, _message。"""
        return ShardRun(outcome=SHARD_RUN_ORPHANED, reason="批次已不存在")

    monkeypatch.setattr(ac_startup_worker, "run_shard", orphaned)
    monkeypatch.setattr(ac_startup_worker, "finalize_if_complete", _no_finalize)
    stream = FakeStream(batches=[[entry("1-0")]])
    with caplog.at_level(logging.INFO):
        await build_consumer(stream)._tick()
    events = [record.getMessage() for record in caplog.records]
    assert "ac_startup_shard_done" not in events
    assert "ac_startup_shard_orphaned" in events
    assert stream.acked == ["1-0"]


async def test_a_cancelled_shard_is_not_acked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证被取消的分片不确认消息。Args: monkeypatch。"""

    async def cancelled(
        _session: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟分片执行被取消。Args: _session, _context, _message。"""
        raise asyncio.CancelledError

    monkeypatch.setattr(ac_startup_worker, "run_shard", cancelled)
    monkeypatch.setattr(ac_startup_worker, "finalize_if_complete", _no_finalize)
    stream = FakeStream(batches=[[entry("1-0")]])
    with pytest.raises(asyncio.CancelledError):
        await build_consumer(stream)._tick()
    assert stream.acked == []


async def _no_finalize(_session: object, _batch_id: uuid.UUID) -> None:
    """空操作收尾替身。Args: _session, _batch_id。"""
    return


async def test_an_unreadable_message_is_acked_without_running(
    calls: list[str],
) -> None:
    """验证无法解析的消息被确认但不执行。Args: calls。"""
    stream = FakeStream(
        batches=[
            [StreamEntry(entry_id="9-0", fields={"envelope_version": "9"})]
        ]
    )
    await build_consumer(stream)._tick()
    assert stream.acked == ["9-0"]
    assert calls == []


async def test_a_failing_shard_is_recorded_and_the_loop_survives(
    calls: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证单分片异常被记录且消费循环继续运行。Args: calls, monkeypatch。"""

    async def boom(
        _session: object, _context: object, _message: ShardMessage
    ) -> int:
        """模拟分片执行抛出异常。Args: _session, _context, _message。"""
        raise RuntimeError("外部数据源不可用")

    monkeypatch.setattr(ac_startup_worker, "run_shard", boom)
    stream = FakeStream(batches=[[entry("1-0")]])
    await build_consumer(stream)._tick()
    assert calls == ["fail:2026-01:外部数据", "finalize"]
    assert stream.acked == ["1-0"]


async def test_a_timed_out_shard_is_recorded_with_a_reason(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证分片超时时写入非空失败原因。Args: monkeypatch。"""
    reasons: list[str] = []

    async def slow(
        _session: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟分片执行超时。Args: _session, _context, _message。"""
        await asyncio.sleep(1.0)
        return ShardRun(outcome=SHARD_RUN_EXTRACTED, episode_count=0)

    async def record(
        _session: object, _message: ShardMessage, *, reason: str
    ) -> None:
        """记录失败原因。Args: _session, _message, reason。"""
        reasons.append(reason)

    monkeypatch.setattr(ac_startup_worker, "run_shard", slow)
    monkeypatch.setattr(ac_startup_worker, "fail_shard", record)
    monkeypatch.setattr(ac_startup_worker, "finalize_if_complete", _no_finalize)
    stream = FakeStream(batches=[[entry("1-0")]])
    await build_consumer(stream, shard_timeout_s=0.01)._tick()
    assert len(reasons) == 1
    assert reasons[0].strip()


async def test_claimed_messages_are_taken_before_new_ones(
    calls: list[str],
) -> None:
    """验证滞留消息优先于新消息被处理。Args: calls。"""
    assert calls == []
    stream = FakeStream(
        batches=[[entry("2-0", month="2026-02")]],
        claims=[[entry("1-0", month="2026-01")]],
    )
    await build_consumer(stream)._tick()
    assert stream.acked == ["1-0"]


async def test_a_queue_outage_does_not_kill_the_loop(
    calls: list[str],
) -> None:
    """验证队列拉取失败不终止消费循环。Args: calls。"""
    stream = FakeStream(failure=DependencyUnavailable("队列暂时不可用"))
    await build_consumer(stream)._tick()
    assert calls == []
    assert stream.acked == []


async def test_stopping_leaves_the_rest_of_the_batch_unacked(
    calls: list[str],
) -> None:
    """验证停止消费后剩余消息保持未确认。Args: calls。"""
    stream = FakeStream(batches=[[entry("1-0"), entry("2-0")]])
    consumer = build_consumer(stream)
    consumer.stop()
    await consumer._tick()
    assert stream.acked == []
    assert calls == []


@pytest.mark.usefixtures("calls")
async def test_the_loop_creates_its_group_before_reading() -> None:
    """验证消费循环在读取前先创建消费组。"""
    stream = FakeStream()
    consumer = build_consumer(stream)
    consumer.stop()
    await consumer.run()
    assert stream.groups == ["g"]


@pytest.mark.usefixtures("calls")
async def test_draining_returns_once_the_message_in_flight_is_done() -> None:
    """验证空闲时排空调用立即返回。"""
    consumer = build_consumer(FakeStream())
    await asyncio.wait_for(consumer.drain(1.0), timeout=2.0)
    assert consumer._idle.is_set() is True


@pytest.mark.usefixtures("calls")
async def test_draining_gives_up_after_the_grace_period() -> None:
    """验证超过宽限期后排空放弃等待。"""
    consumer = build_consumer(FakeStream())
    consumer._idle.clear()
    await asyncio.wait_for(consumer.drain(0.01), timeout=2.0)
    assert consumer._idle.is_set() is False


async def test_the_loop_keeps_ticking_until_it_is_told_to_stop(
    calls: list[str],
) -> None:
    """验证消费循环持续运行直至收到停止信号。Args: calls。"""
    stream = FakeStream(batches=[[entry("1-0")]])
    consumer = build_consumer(stream)
    stream.on_empty = consumer.stop
    await consumer.run()
    assert stream.acked == ["1-0"]
    assert calls == [f"run:2026-01:{TRACE_ID}", "finalize"]


@dataclass
class FailingStream(FakeStream):
    """发布操作恒抛出依赖不可用异常的流替身。"""

    async def publish(self, stream: str, fields: dict[str, str]) -> str:
        """抛出依赖不可用异常。Args: stream, fields。"""
        raise DependencyUnavailable(f"队列暂时不可用：{stream}/{len(fields)}")


async def test_a_dispatch_that_cannot_reach_the_queue_fails_the_batch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证派发队列不可达时将批次标记为失败。Args: monkeypatch。"""
    failed: list[uuid.UUID] = []

    async def fake_fail(_session: object, batch_id: uuid.UUID) -> None:
        """记录失败的批次 ID。Args: _session, batch_id。"""
        failed.append(batch_id)

    monkeypatch.setattr(ac_startup_service, "fail_batch", fake_fail)
    await ac_startup_service.dispatch_shards(
        cast(StreamLike, FailingStream()),
        cast(Database, FakeDatabase()),
        target=TARGET,
        plan=ac_startup_service.ShardDispatch(
            batch_id=BATCH_ID,
            messages=(
                ShardMessage(
                    batch_id=BATCH_ID,
                    room_id=ROOM_ID,
                    month="2026-01",
                    traceparent=TRACEPARENT,
                ),
            ),
        ),
    )
    assert failed == [BATCH_ID]


async def test_a_dispatch_that_reaches_the_queue_publishes_every_shard() -> (
    None
):
    """验证队列可用时派发全部计划分片。"""
    stream = FakeStream()
    await ac_startup_service.dispatch_shards(
        cast(StreamLike, stream),
        cast(Database, FakeDatabase()),
        target=TARGET,
        plan=ac_startup_service.ShardDispatch(
            batch_id=BATCH_ID,
            messages=tuple(
                ShardMessage(
                    batch_id=BATCH_ID,
                    room_id=ROOM_ID,
                    month=month,
                    traceparent=TRACEPARENT,
                )
                for month in ("2026-01", "2026-02")
            ),
        ),
    )
    assert stream.published == 2


async def test_finalize_failure_does_not_ack_and_allows_replay(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """验证收尾失败不确认、重放成功再确认。Args: monkeypatch, caplog。"""
    attempts = 0

    async def fake_run(
        _session: object, _context: object, _message: ShardMessage
    ) -> ShardRun:
        """模拟分片抽取成功。Args: _session, _context, _message。"""
        return ShardRun(outcome=SHARD_RUN_EXTRACTED, episode_count=1)

    async def flaky_finalize(_session: object, _batch_id: uuid.UUID) -> None:
        """模拟首次收尾失败、第二次成功。Args: _session, _batch_id。"""
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("transient db error during finalize")

    monkeypatch.setattr(ac_startup_worker, "run_shard", fake_run)
    monkeypatch.setattr(
        ac_startup_worker, "finalize_if_complete", flaky_finalize
    )
    stream = FakeStream(batches=[[entry("1-0")], [entry("1-0")]])
    consumer = build_consumer(stream)

    with caplog.at_level(logging.ERROR):
        await consumer._tick()
    assert stream.acked == []
    assert any(
        "ac_startup_batch_finalize_failed" in record.getMessage()
        for record in caplog.records
    )

    await consumer._tick()
    assert attempts == 2
    assert stream.acked == ["1-0"]


async def test_find_current_with_should_lock_emits_for_update() -> None:
    """验证按需加锁查询当前批次时附加行锁子句。"""
    captured: list[str] = []

    class _FakeScalarResult:
        """模拟标量查询结果。"""

        def scalar_one_or_none(self) -> None:
            """返回空标量结果。"""
            return None  # noqa: RET501

    class _RecordingSession:
        """记录执行语句的会话替身。"""

        async def execute(self, statement: object) -> _FakeScalarResult:
            """记录语句文本并返回空结果。Args: statement。"""
            captured.append(str(statement))
            return _FakeScalarResult()

    await ac_startup_batch_crud.find_current(
        cast(AsyncSession, _RecordingSession()), ROOM_ID, should_lock=False
    )
    await ac_startup_batch_crud.find_current(
        cast(AsyncSession, _RecordingSession()), ROOM_ID, should_lock=True
    )
    assert "FOR UPDATE" not in captured[0].upper()
    assert "FOR UPDATE" in captured[1].upper()

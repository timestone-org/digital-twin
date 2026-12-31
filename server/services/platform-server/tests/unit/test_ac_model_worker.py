"""训练消费循环与队列信封确认契约的单元测试。"""

import asyncio
import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import cast

import pytest
from integration.legacy_ac_trainer import (
    TRAIN_RUN_FAILED,
    TRAIN_RUN_NOT_REQUESTED,
    TRAIN_RUN_ORPHANED,
    TRAIN_RUN_TRAINED,
    TrainRun,
)
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from lib.errors import DependencyUnavailable
from lib.logging import current_log_context
from lib.stream import StreamEntry, StreamGroup, StreamLike
from platform_server.apps.hvac.services import (
    ac_model_queue,
    ac_model_service,
    ac_model_worker,
)
from platform_server.apps.hvac.services.ac_model_worker import (
    TrainerOptions,
    TrainingConsumer,
)
from platform_server.apps.hvac.services.ac_workflow_training import (
    WorkflowTrainer,
)

TARGET = StreamGroup(stream="s", group="g", consumer="c")  # 测试消费组目标
TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"  # 测试链路跟踪标识
TRACEPARENT = f"00-{TRACE_ID}-00f067aa0ba902b7-01"  # 测试链路传播头
MODEL_ID = uuid.UUID("33333333-3333-3333-3333-333333333333")  # 测试模型标识


@dataclass
class FakeDatabase:
    """提供会话上下文并计数打开次数的测试数据库替身。"""

    opened: int = 0

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """返回一个测试会话上下文并递增打开次数。"""
        self.opened += 1
        yield cast(AsyncSession, object())


@dataclass
class FakeStream:
    """按批回放消息并记录确认结果的测试消息流替身。"""

    batches: list[list[StreamEntry]] = field(
        default_factory=list[list[StreamEntry]]
    )
    claims: list[list[StreamEntry]] = field(
        default_factory=list[list[StreamEntry]]
    )
    acked: list[str] = field(default_factory=list[str])
    groups: list[str] = field(default_factory=list[str])
    failure: Exception | None = None
    on_empty: Callable[[], None] | None = None

    async def publish(self, stream: str, fields: dict[str, str]) -> str:
        """模拟发布消息并返回目标流名称。

        Args: stream, fields。
        """
        del fields
        return stream

    async def ensure_group(self, target: StreamGroup) -> None:
        """记录已确保创建的消费组名称。

        Args: target。
        """
        self.groups.append(target.group)

    async def read_group(
        self, target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        """按预设批次或故障返回读取到的消息。

        Args: target, count, block_ms。
        """
        del target, count, block_ms
        if self.failure is not None:
            caught = self.failure
            self.failure = None
            raise caught
        if self.batches:
            return self.batches.pop(0)
        if self.on_empty is not None:
            self.on_empty()
        return []

    async def claim_stale(
        self, target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        """返回预设的待认领滞留消息批次。

        Args: target, min_idle_ms, count。
        """
        del target, min_idle_ms, count
        return self.claims.pop(0) if self.claims else []

    async def ack(self, target: StreamGroup, entry_id: str) -> None:
        """记录已确认的消息标识。

        Args: target, entry_id。
        """
        del target
        self.acked.append(entry_id)

    async def close(self) -> None:
        """清理剩余测试消息批次。"""
        self.batches.clear()


def entry(entry_id: str) -> StreamEntry:
    """构造一条包含标准信封字段的测试训练消息。

    Args: entry_id。
    """
    return StreamEntry(
        entry_id=entry_id,
        fields=ac_model_queue.TrainMessage(
            model_id=MODEL_ID, traceparent=TRACEPARENT
        ).to_fields(),
    )


class FakeProcess:
    """记录终止调用次数的测试子进程替身。"""

    def __init__(self) -> None:
        """初始化测试子进程替身。"""
        self.killed = 0

    def kill(self) -> None:
        """模拟终止子进程并累加次数。"""
        self.killed += 1


class FakeExecutor:
    """提供可控进程映射与关闭计数的测试执行器替身。"""

    def __init__(self) -> None:
        """初始化测试执行器替身。"""
        self.process = FakeProcess()
        self._processes = {1: self.process}
        self.shutdowns = 0

    def shutdown(self, **kwargs: object) -> None:
        """模拟关闭执行器并累加关闭次数。

        Args: kwargs。
        """
        del kwargs
        self.shutdowns += 1


def build(
    stream: FakeStream,
    *,
    timeout_s: float = 5.0,
) -> TrainingConsumer:
    """构造使用测试替身装配的训练消费者。

    Args: stream, timeout_s。
    """
    return TrainingConsumer(
        database=cast(Database, FakeDatabase()),
        stream=cast(StreamLike, stream),
        workflow_trainer=WorkflowTrainer(
            cast(Database, FakeDatabase()), cast(StreamLike, stream), TARGET
        ),
        options=TrainerOptions(
            target=TARGET,
            prefetch=1,
            block_ms=10,
            claim_idle_ms=1000,
            train_timeout_s=timeout_s,
            timezone="Asia/Shanghai",
        ),
    )


@pytest.mark.parametrize(
    "precomputed_batch_id", [None, uuid.UUID(int=3)], ids=["current", "pinned"]
)
async def test_a_trained_message_is_acked(
    monkeypatch: pytest.MonkeyPatch,
    precomputed_batch_id: uuid.UUID | None,
) -> None:
    """验证训练完成后确认消息并恢复链路上下文与预计算批次标识。

    Args: monkeypatch, precomputed_batch_id。
    """
    seen: list[tuple[uuid.UUID, str | None, uuid.UUID | None]] = []

    async def fake_run(
        _trainer: WorkflowTrainer,
        message: ac_model_queue.TrainMessage,
        _timezone: str,
    ) -> TrainRun:
        """记录收到的训练参数并返回训练成功。

        Args: _trainer, message, _timezone。
        """
        seen.append(
            (
                message.model_id,
                current_log_context().trace_id,
                message.precomputed_batch_id,
            )
        )
        return TrainRun(TRAIN_RUN_TRAINED)

    monkeypatch.setattr(WorkflowTrainer, "train", fake_run)
    original = entry("1-1")
    fields = dict(original.fields)
    if precomputed_batch_id is not None:
        fields.update(precomputed_batch_id=str(precomputed_batch_id))
    stream = FakeStream(
        batches=[[StreamEntry(entry_id=original.entry_id, fields=fields)]]
    )
    consumer = build(stream)
    await consumer._tick()
    assert stream.acked == ["1-1"]
    assert seen == [(MODEL_ID, TRACE_ID, precomputed_batch_id)]


async def test_an_unreadable_message_is_acked_and_dropped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证不可解析消息会被确认丢弃且不触发训练。

    Args: monkeypatch。
    """

    async def fail_run(*args: object, **kwargs: object) -> TrainRun:
        """在误触发训练时抛出断言错误。Args: args, kwargs。"""
        del args, kwargs
        raise AssertionError("不该走到训练")

    monkeypatch.setattr(WorkflowTrainer, "train", fail_run)
    stream = FakeStream(
        batches=[[StreamEntry(entry_id="9-9", fields={"who": "?"})]]
    )
    await build(stream)._tick()
    assert stream.acked == ["9-9"]


async def test_a_training_exception_marks_the_model_failed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证训练抛出异常时会记录失败原因并确认消息。

    Args: monkeypatch。
    """
    failures: list[str] = []

    async def explode(*args: object, **kwargs: object) -> TrainRun:
        """模拟训练执行异常。Args: args, kwargs。"""
        del args, kwargs
        raise RuntimeError("拟合炸了")

    async def record(
        database: Database,
        model_id: uuid.UUID,
        *,
        reason: str,
        dispatch_id: uuid.UUID | None = None,
    ) -> None:
        """记录训练失败原因。Args: database, model_id, reason, dispatch_id。"""
        del database, model_id, dispatch_id
        failures.append(reason)

    monkeypatch.setattr(WorkflowTrainer, "train", explode)
    monkeypatch.setattr(ac_model_worker, "mark_failed", record)
    stream = FakeStream(batches=[[entry("2-2")]])
    await build(stream)._tick()
    assert failures == ["拟合炸了"]
    assert stream.acked == ["2-2"]


async def test_a_timeout_is_recorded_as_a_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证训练超时会记录失败原因并确认消息。

    Args: monkeypatch。
    """
    failures: list[str] = []

    async def hang(*args: object, **kwargs: object) -> TrainRun:
        """模拟长时间阻塞的训练任务。Args: args, kwargs。"""
        del args, kwargs
        await asyncio.sleep(60)
        return TrainRun(TRAIN_RUN_TRAINED)

    async def record(
        database: Database,
        model_id: uuid.UUID,
        *,
        reason: str,
        dispatch_id: uuid.UUID | None = None,
    ) -> None:
        """记录超时失败原因。Args: database, model_id, reason, dispatch_id。"""
        del database, model_id, dispatch_id
        failures.append(reason)

    monkeypatch.setattr(WorkflowTrainer, "train", hang)
    monkeypatch.setattr(ac_model_worker, "mark_failed", record)
    stream = FakeStream(batches=[[entry("3-3")]])
    await build(stream, timeout_s=0.01)._tick()
    assert len(failures) == 1
    assert "秒" in failures[0]
    assert stream.acked == ["3-3"]


def test_the_envelope_round_trips() -> None:
    """验证训练消息信封可无损往返编解码。"""
    message = ac_model_queue.TrainMessage(
        model_id=MODEL_ID, traceparent=TRACEPARENT
    )
    assert ac_model_queue.decode(message.to_fields()) == message


@pytest.mark.parametrize(
    "fields",
    [
        {},
        {"envelope_version": "0", "model_id": str(MODEL_ID)},
        {"envelope_version": "1", "model_id": "not-a-uuid"},
        {"envelope_version": "1", "model_id": str(MODEL_ID)},
    ],
)
def test_unreadable_envelopes_decode_to_none(fields: dict[str, str]) -> None:
    """验证无效或残缺信封字段解码为空。

    Args: fields。
    """
    assert ac_model_queue.decode(fields) is None


async def test_the_loop_runs_until_stopped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证消费循环处理认领与新消息直至收到停止信号。

    Args: monkeypatch。
    """

    async def fake_run(*args: object, **kwargs: object) -> TrainRun:
        """返回训练成功结果。Args: args, kwargs。"""
        del args, kwargs
        return TrainRun(TRAIN_RUN_TRAINED)

    monkeypatch.setattr(WorkflowTrainer, "train", fake_run)
    stream = FakeStream(claims=[[entry("0-1")]], batches=[[entry("1-1")]])
    consumer = build(stream)
    stream.on_empty = consumer.stop
    await consumer.run()
    assert stream.acked == ["0-1", "1-1"]
    assert stream.groups[0] == "g"


async def test_a_fetch_failure_is_a_warning_not_a_crash(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证瞬时拉取失败后消费循环继续处理后续消息。

    Args: monkeypatch。
    """

    async def fake_run(*args: object, **kwargs: object) -> TrainRun:
        """返回训练成功结果。Args: args, kwargs。"""
        del args, kwargs
        return TrainRun(TRAIN_RUN_TRAINED)

    monkeypatch.setattr(WorkflowTrainer, "train", fake_run)
    stream = FakeStream(
        failure=DependencyUnavailable("队列暂时不可用"),
        batches=[[entry("2-1")]],
    )
    consumer = build(stream)
    stream.on_empty = consumer.stop
    await consumer.run()
    assert stream.acked == ["2-1"]


async def test_stopping_mid_batch_leaves_the_rest_unacked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证批处理中途停止时仅确认当前已完成消息。

    Args: monkeypatch。
    """
    consumer_box: list[TrainingConsumer] = []

    async def fake_run(*args: object, **kwargs: object) -> TrainRun:
        """触发停止信号并返回训练成功。Args: args, kwargs。"""
        del args, kwargs
        consumer_box[0].stop()
        return TrainRun(TRAIN_RUN_TRAINED)

    monkeypatch.setattr(WorkflowTrainer, "train", fake_run)
    stream = FakeStream(batches=[[entry("3-1"), entry("3-2")]])
    consumer = build(stream)
    consumer_box.append(consumer)
    await consumer.run()
    assert stream.acked == ["3-1"]


async def test_drain_waits_out_the_inflight_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证排空操作支持空闲返回并在有在途消息时受超时控制。

    Args: monkeypatch。
    """
    consumer = build(FakeStream())
    await consumer.drain(0.1)

    release = asyncio.Event()

    async def slow_run(*args: object, **kwargs: object) -> TrainRun:
        """等待放行信号后返回训练成功。Args: args, kwargs。"""
        del args, kwargs
        await release.wait()
        return TrainRun(TRAIN_RUN_TRAINED)

    monkeypatch.setattr(WorkflowTrainer, "train", slow_run)
    stream = FakeStream(batches=[[entry("4-1")]])
    busy = build(stream)
    tick = asyncio.create_task(busy._tick())
    await asyncio.sleep(0)
    await busy.drain(0.01)
    release.set()
    await tick
    assert stream.acked == ["4-1"]


async def test_untrained_deliveries_are_acknowledged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证失败、孤立或未请求训练的消息均会被确认。

    Args: monkeypatch。
    """
    outcomes = [
        TrainRun(TRAIN_RUN_FAILED, reason="样本不够"),
        TrainRun(TRAIN_RUN_ORPHANED, reason="模型已被删除"),
        TrainRun(TRAIN_RUN_NOT_REQUESTED),
    ]

    async def fake_run(*args: object, **kwargs: object) -> TrainRun:
        """按顺序弹出预设训练结果。Args: args, kwargs。"""
        del args, kwargs
        return outcomes.pop(0)

    monkeypatch.setattr(WorkflowTrainer, "train", fake_run)
    stream = FakeStream(batches=[[entry("5-1"), entry("5-2"), entry("5-3")]])
    await build(stream)._tick()
    assert stream.acked == ["5-1", "5-2", "5-3"]


async def test_a_failed_dispatch_marks_the_model_failed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证投递训练消息失败时会将对应模型标记为失败。

    Args: monkeypatch。
    """
    marked: list[str] = []

    @dataclass
    class ExplodingStream:
        """模拟发布失败的消息流替身。"""

        async def publish(self, stream: str, fields: dict[str, str]) -> str:
            """模拟发布时抛出依赖不可用异常。Args: stream, fields。"""
            del stream, fields
            raise DependencyUnavailable("队列暂时不可用")

    async def record(
        database: Database,
        model_id: uuid.UUID,
        *,
        reason: str,
        dispatch_id: uuid.UUID | None = None,
    ) -> None:
        """记录失败原因占位。Args: database, model_id, reason, dispatch_id。"""
        del database, model_id, dispatch_id
        marked.append(reason)

    monkeypatch.setattr(ac_model_service, "_open_and_fail", None)

    async def fake_open_and_fail(
        database: Database, model_id: uuid.UUID
    ) -> None:
        """记录被标记失败的模型标识。Args: database, model_id。"""
        del database
        marked.append(str(model_id))

    monkeypatch.setattr(ac_model_service, "_open_and_fail", fake_open_and_fail)
    del record
    await ac_model_service.dispatch_training(
        cast(StreamLike, ExplodingStream()),
        cast(Database, FakeDatabase()),
        target=TARGET,
        message=ac_model_queue.TrainMessage(
            model_id=MODEL_ID, traceparent=TRACEPARENT
        ),
    )
    assert marked == [str(MODEL_ID)]

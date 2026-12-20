"""运行消费循环的消息处理、确认与关停行为测试。"""

import asyncio
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest

from lib.stream import StreamGroup
from platform_server.apps.modeling.services import run_queue
from platform_server.apps.modeling.services.run_dispatch import (
    DispatchOptions,
    DispatchReport,
)
from platform_server.apps.modeling.services.run_pool import NodePool
from platform_server.apps.modeling.services.run_worker import (
    RunConsumer,
    RunConsumerOptions,
)
from unit.source_fakes import InMemoryStream

TARGET = StreamGroup(  # 测试队列目标
    stream="platform:modeling:run", group="modeling-runners", consumer="one"
)
BLOCK_MS = 5  # 拉取阻塞毫秒数
KEEP_PER_PIPELINE = 20  # 每条流水线保留的运行明细数

NODE_TIMEOUT_S = 30.0  # 单节点执行超时秒数


@dataclass
class RecordingSessions:
    """禁止消费循环自行开会话的会话工厂假件。"""

    opened: int = 0

    def session(self) -> object:  # pragma: no cover - 本组用例不该走到
        """断言消费循环不会直接开启会话。"""
        self.opened += 1
        raise AssertionError("消费循环不该自己开会话")


@dataclass
class RecordingDispatch:
    """把 `execute_run` 换成一个只记账的假件。"""

    seen: list[uuid.UUID] = field(default_factory=list[uuid.UUID])
    offsets: list[int] = field(default_factory=list[int])
    zones: list[str | None] = field(default_factory=list[str | None])
    error: Exception | None = None
    outcome: str = "done"

    async def __call__(self, *_args: object, **kwargs: object) -> object:
        """记录编排调用参数并返回预设结果。

        Args: _args, kwargs。
        """
        run_id = kwargs["run_id"]
        assert isinstance(run_id, uuid.UUID)
        options = kwargs["options"]
        assert isinstance(options, DispatchOptions)
        assert isinstance(options.pool, NodePool)
        self.seen.append(run_id)
        self.offsets.append(options.tz_offset_minutes)
        self.zones.append(options.business_timezone)
        if self.error is not None:
            raise self.error
        return DispatchReport(outcome=self.outcome, status="succeeded")


def consumer_of(
    stream: InMemoryStream,
    *,
    zone: str = "Asia/Shanghai",
    clock: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> RunConsumer:
    """造一个消费者。

    Args: stream, zone, clock。
    """
    return RunConsumer(
        sessions=RecordingSessions(),  # pyright: ignore[reportArgumentType]
        stream=stream,
        pool=NodePool(factory=_NoPool),
        options=RunConsumerOptions(
            target=TARGET,
            prefetch=1,
            block_ms=BLOCK_MS,
            claim_idle_ms=1000,
            node_timeout_s=NODE_TIMEOUT_S,
            business_zone=ZoneInfo(zone),
            keep_per_pipeline=KEEP_PER_PIPELINE,
            clock=clock,
        ),
    )


class _NoPool:
    """一个从不被用到的执行器：本组用例把编排整个换掉了。"""

    def submit(self, *_args: object, **_kwargs: object) -> object:
        """断言不会提交真实算子任务。Args: _args, _kwargs。"""
        raise AssertionError("本组用例不该真去跑算子")

    def shutdown(self, **_kwargs: object) -> None:
        """空实现关闭接口。Args: _kwargs。"""
        return None  # noqa: RET501


async def test_a_message_is_processed_then_acked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证消息在处理完成后才执行确认。

    Args: monkeypatch。
    """
    stream = InMemoryStream()
    run_id = uuid.uuid4()
    await stream.publish(
        TARGET.stream, run_queue.new_message(run_id).to_fields()
    )
    dispatch = RecordingDispatch()
    monkeypatch.setattr(
        "platform_server.apps.modeling.services.run_worker.execute_run",
        dispatch,
    )
    completed: list[uuid.UUID] = []

    async def finish(
        _sessions: object, identity: uuid.UUID, _store: object, *, pool: object
    ) -> None:
        """记录已完成的运行编号。Args: _sessions, identity, _store, pool。"""
        assert pool is not None
        completed.append(identity)

    monkeypatch.setattr(
        "platform_server.apps.modeling.services.run_worker.complete_training",
        finish,
    )
    consumer = consumer_of(stream)
    await consumer._tick()
    assert dispatch.seen == [run_id]
    assert completed == [run_id]
    assert len(stream.acked) == 1


async def test_the_business_offset_follows_daylight_saving_per_run(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证每次运行的业务时区偏移随夏令时动态计算。

    Args: monkeypatch。
    """
    moments = iter(
        (datetime(2026, 1, 15, tzinfo=UTC), datetime(2026, 7, 15, tzinfo=UTC))
    )
    stream = InMemoryStream()
    for _ in range(2):
        await stream.publish(
            TARGET.stream, run_queue.new_message(uuid.uuid4()).to_fields()
        )
    dispatch = RecordingDispatch()
    monkeypatch.setattr(
        "platform_server.apps.modeling.services.run_worker.execute_run",
        dispatch,
    )

    async def finish(*_args: object) -> None:
        """空实现完成回调。Args: _args。"""
        return None  # noqa: RET501

    monkeypatch.setattr(
        "platform_server.apps.modeling.services.run_worker.complete_training",
        finish,
    )
    consumer = consumer_of(
        stream, zone="Europe/Berlin", clock=lambda: next(moments)
    )
    await consumer._tick()
    await consumer._tick()
    assert dispatch.offsets == [60, 120]
    assert dispatch.zones == ["Europe/Berlin", "Europe/Berlin"]


async def test_an_unreadable_message_is_dropped_not_retried(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证无法解析的消息被确认丢弃而不重投。

    Args: monkeypatch。
    """
    stream = InMemoryStream()
    await stream.publish(TARGET.stream, {"envelope_version": "999"})
    dispatch = RecordingDispatch()
    monkeypatch.setattr(
        "platform_server.apps.modeling.services.run_worker.execute_run",
        dispatch,
    )
    await consumer_of(stream)._tick()
    assert dispatch.seen == []
    assert len(stream.acked) == 1


async def test_a_busy_training_keeps_its_message_unacknowledged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证训练繁忙时消息保持未确认状态。

    Args: monkeypatch。
    """
    stream = InMemoryStream()
    run_id = uuid.uuid4()
    await stream.publish(
        TARGET.stream, run_queue.new_message(run_id).to_fields()
    )
    dispatch = RecordingDispatch(outcome="busy")
    monkeypatch.setattr(
        "platform_server.apps.modeling.services.run_worker.execute_run",
        dispatch,
    )
    await consumer_of(stream)._tick()
    assert dispatch.seen == [run_id]
    assert stream.acked == []


async def test_publication_failure_keeps_message_pending_and_loop_alive(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发布失败时消息保持待处理且循环继续运行。

    Args: monkeypatch。
    """
    stream = InMemoryStream()
    identities = [uuid.uuid4(), uuid.uuid4()]
    for identity in identities:
        await stream.publish(
            TARGET.stream, run_queue.new_message(identity).to_fields()
        )
    dispatch = RecordingDispatch()
    completed: list[uuid.UUID] = []

    async def finish(
        _sessions: object, identity: uuid.UUID, _store: object, *, pool: object
    ) -> None:
        """对首条运行模拟异常并记录后续运行。

        Args: _sessions, identity, _store, pool。
        """
        assert pool is not None
        if identity == identities[0]:
            raise RuntimeError("数据库暂不可用")
        completed.append(identity)

    monkeypatch.setattr(
        "platform_server.apps.modeling.services.run_worker.execute_run",
        dispatch,
    )
    monkeypatch.setattr(
        "platform_server.apps.modeling.services.run_worker.complete_training",
        finish,
    )
    consumer = consumer_of(stream)
    await consumer._tick()
    assert stream.acked == []
    await consumer._tick()
    assert len(stream.acked) == 1
    assert completed == [identities[1]]


async def test_an_orchestration_error_keeps_the_message_pending(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证编排异常时消息保持未确认状态。

    Args: monkeypatch。
    """
    stream = InMemoryStream()
    await stream.publish(
        TARGET.stream, run_queue.new_message(uuid.uuid4()).to_fields()
    )
    dispatch = RecordingDispatch(error=RuntimeError("崩了"))
    monkeypatch.setattr(
        "platform_server.apps.modeling.services.run_worker.execute_run",
        dispatch,
    )
    await consumer_of(stream)._tick()
    assert len(dispatch.seen) == 1
    assert stream.acked == []


async def test_stopping_skips_the_rest_of_the_batch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证收到停止信号后跳过批次内剩余消息。

    Args: monkeypatch。
    """
    stream = InMemoryStream()
    for _ in range(2):
        await stream.publish(
            TARGET.stream, run_queue.new_message(uuid.uuid4()).to_fields()
        )
    dispatch = RecordingDispatch()
    monkeypatch.setattr(
        "platform_server.apps.modeling.services.run_worker.execute_run",
        dispatch,
    )
    consumer = consumer_of(stream)
    consumer.stop()
    await consumer._tick()
    assert dispatch.seen == []


async def test_drain_returns_once_the_loop_is_idle() -> None:
    """验证空闲状态下排空操作立即返回。"""
    consumer = consumer_of(InMemoryStream())
    started = asyncio.get_running_loop().time()
    await asyncio.wait_for(consumer.drain(5.0), timeout=2.0)
    assert asyncio.get_running_loop().time() - started < 1.0


async def test_the_envelope_round_trips() -> None:
    """验证消息信封编码解码往返且包含链路标识。"""
    run_id = uuid.uuid4()
    fields = run_queue.new_message(run_id).to_fields()
    assert fields["traceparent"]
    decoded = run_queue.decode(fields)
    assert decoded is not None
    assert decoded.run_id == run_id


async def test_an_envelope_without_traceparent_is_rejected() -> None:
    """验证缺少链路标识的消息信封会被拒绝。"""
    fields = run_queue.new_message(uuid.uuid4()).to_fields()
    fields["traceparent"] = ""
    assert run_queue.decode(fields) is None

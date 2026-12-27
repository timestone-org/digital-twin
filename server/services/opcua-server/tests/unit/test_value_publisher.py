"""验证值发布器的合并窗口、实例隔离、分片、链路追踪捕获与关停冲刷契约。"""

import asyncio
import inspect
import uuid
from collections.abc import Callable

from lib.logging.context import bind_log_context, reset_log_context
from opcua_server.apps.instance.services.value_publisher import (
    ValuePublisher,
    _shards,
)

INSTANCE = uuid.UUID("3fa85f64-5717-4562-b3fc-2c963f66afa6")  # 测试实例 ID
OTHER = uuid.UUID("7c9e6679-7425-40de-944b-e07fc1f90ae7")  # 第二测试实例 ID

CONDITION_TIMEOUT_S = 5.0  # 异步条件等待超时秒数
CONDITION_POLL_S = 0.01  # 异步条件轮询间隔秒数


async def _eventually(predicate: Callable[[], bool]) -> bool:
    """在超时前轮询等待条件谓词成立。Args: predicate。"""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + CONDITION_TIMEOUT_S
    while loop.time() < deadline:
        if predicate():
            return True
        await asyncio.sleep(CONDITION_POLL_S)
    return predicate()


class FakeRealtime:
    """记录推送调用的实时客户端测试替身。"""

    def __init__(self, *, is_up: bool = True) -> None:
        """初始化推送记录与返回值开关。Args: is_up。"""
        self.calls: list[tuple[uuid.UUID, list[dict[str, object]]]] = []
        self.traces: list[str | None] = []
        self._is_up = is_up

    async def publish(
        self,
        instance_id: uuid.UUID,
        items: list[dict[str, object]],
        *,
        traceparent: str | None = None,
    ) -> bool:
        """记录推送载荷与链路追踪头并返回预设状态。

        Args: instance_id, items, traceparent。
        """
        self.calls.append((instance_id, items))
        self.traces.append(traceparent)
        return self._is_up


def _publisher(
    realtime: FakeRealtime, *, max_items: int = 500
) -> ValuePublisher:
    """构造绑定测试替身的值发布器实例。Args: realtime, max_items。"""
    return ValuePublisher(
        realtime=realtime,  # type: ignore[arg-type]  # 结构相同的假件
        window_ms=1000,
        max_items=max_items,
    )


async def test_the_window_keeps_only_the_last_value_per_node() -> None:
    """验证同一窗口内同节点只保留最后一次记录的值。"""
    realtime = FakeRealtime()
    publisher = _publisher(realtime)
    for value in (1, 2, 3):
        publisher.record(INSTANCE, "temp", value)
    await publisher.flush()
    assert realtime.calls == [(INSTANCE, [{"identifier": "temp", "value": 3}])]


async def test_different_nodes_are_all_kept() -> None:
    """验证同一窗口内不同节点的记录均被保留。"""
    realtime = FakeRealtime()
    publisher = _publisher(realtime)
    publisher.record(INSTANCE, "temp", 1)
    publisher.record(INSTANCE, "flow", 2)
    await publisher.flush()
    _target, items = realtime.calls[0]
    assert {item["identifier"] for item in items} == {"temp", "flow"}


async def test_each_instance_gets_its_own_batch() -> None:
    """验证不同实例的变更按实例独立成批推送。"""
    realtime = FakeRealtime()
    publisher = _publisher(realtime)
    publisher.record(INSTANCE, "temp", 1)
    publisher.record(OTHER, "temp", 2)
    await publisher.flush()
    assert {call[0] for call in realtime.calls} == {INSTANCE, OTHER}
    assert len(realtime.calls) == 2


async def test_flushing_twice_does_not_resend() -> None:
    """验证重复冲刷不会重发已推送的数据。"""
    realtime = FakeRealtime()
    publisher = _publisher(realtime)
    publisher.record(INSTANCE, "temp", 1)
    await publisher.flush()
    await publisher.flush()
    assert len(realtime.calls) == 1


async def test_an_oversized_batch_is_sharded_by_the_publisher() -> None:
    """验证超出单批上限的记录由发布器按上限分片发送。"""
    realtime = FakeRealtime()
    publisher = _publisher(realtime, max_items=2)
    for index in range(5):
        publisher.record(INSTANCE, f"n{index}", index)
    await publisher.flush()
    assert [len(items) for _target, items in realtime.calls] == [2, 2, 1]


async def test_a_failed_shard_stops_that_batch_without_retrying() -> None:
    """验证某分片发送失败后中止当前批次且不重推。"""
    realtime = FakeRealtime(is_up=False)
    publisher = _publisher(realtime, max_items=2)
    for index in range(5):
        publisher.record(INSTANCE, f"n{index}", index)
    await publisher.flush()
    assert len(realtime.calls) == 1


async def test_stop_flushes_what_is_still_pending() -> None:
    """验证停止发布器会冲刷待发送的剩余记录。"""
    realtime = FakeRealtime()
    publisher = _publisher(realtime)
    await publisher.start()
    publisher.record(INSTANCE, "temp", 9)
    await publisher.stop()
    assert realtime.calls == [(INSTANCE, [{"identifier": "temp", "value": 9}])]


def test_shards_never_lose_an_item() -> None:
    """验证分片辅助函数完整保留所有元素且顺序不变。"""
    items = [{"identifier": f"n{index}"} for index in range(7)]
    assert [item for shard in _shards(items, 3) for item in shard] == items


async def test_starting_twice_is_idempotent() -> None:
    """验证重复启动发布器具有幂等性。"""
    realtime = FakeRealtime()
    publisher = _publisher(realtime)
    await publisher.start()
    await publisher.start()
    await publisher.stop()
    assert realtime.calls == []


async def test_the_trace_is_captured_when_recording_not_when_flushing() -> None:
    """验证链路追踪上下文在记录时捕获并在冲刷时透传。"""
    realtime = FakeRealtime()
    publisher = _publisher(realtime)
    token = bind_log_context(trace_id="a" * 32, span_id="b" * 16)
    try:
        publisher.record(INSTANCE, "temp", 1)
    finally:
        reset_log_context(token)
    await publisher.flush()
    assert realtime.traces == [f"00-{'a' * 32}-{'b' * 16}-01"]


class ExplodingRealtime:
    """始终抛出异常的实时客户端测试替身。"""

    def __init__(self) -> None:
        """初始化异常推送计数与最后参数记录。"""
        self.calls = 0
        self.last: tuple[uuid.UUID, list[dict[str, object]], str | None] | None
        self.last = None

    async def publish(
        self,
        instance_id: uuid.UUID,
        items: list[dict[str, object]],
        *,
        traceparent: str | None = None,
    ) -> bool:
        """记录调用并抛出运行时异常。Args: instance_id, items, traceparent。"""
        self.calls += 1
        self.last = (instance_id, items, traceparent)
        raise RuntimeError("boom")


async def test_the_loop_flushes_on_the_window_cadence() -> None:
    """验证后台循环按窗口周期自动冲刷已记录的值。"""
    realtime = FakeRealtime()
    publisher = ValuePublisher(
        realtime=realtime,  # type: ignore[arg-type]  # 结构相同的假件
        window_ms=10,
        max_items=500,
    )
    await publisher.start()
    try:
        publisher.record(INSTANCE, "temp", 1)
        assert await _eventually(lambda: bool(realtime.calls))
    finally:
        await publisher.stop()


async def test_a_flush_failure_does_not_stop_the_loop() -> None:
    """验证单轮冲刷异常不会终止后续周期的自动推送。"""
    realtime = ExplodingRealtime()
    publisher = ValuePublisher(
        realtime=realtime,  # type: ignore[arg-type]  # 结构相同的假件
        window_ms=10,
        max_items=500,
    )
    await publisher.start()
    try:
        publisher.record(INSTANCE, "temp", 1)
        assert await _eventually(lambda: realtime.calls >= 1)
        publisher.record(INSTANCE, "temp", 2)
        assert await _eventually(lambda: realtime.calls >= 2)
    finally:
        await publisher.stop()


async def test_a_failing_instance_does_not_cost_the_others_their_values() -> (
    None
):
    """验证单个实例推送异常不影响同批其他实例完成推送。"""

    class FailingFirst(FakeRealtime):
        """对指定实例抛出异常的实时客户端替身。"""

        async def publish(
            self,
            instance_id: uuid.UUID,
            items: list[dict[str, object]],
            *,
            traceparent: str | None = None,
        ) -> bool:
            """对首个测试实例抛错，其余委托父类处理。

            Args: instance_id, items, traceparent。
            """
            if instance_id == INSTANCE:
                raise TypeError("not JSON serializable")
            return await super().publish(
                instance_id, items, traceparent=traceparent
            )

    realtime = FailingFirst()
    publisher = _publisher(realtime)
    publisher.record(INSTANCE, "temp", 1)
    publisher.record(OTHER, "temp", 2)
    await publisher.flush()
    assert realtime.calls == [(OTHER, [{"identifier": "temp", "value": 2}])]


async def test_stop_preserves_inflight_flush_batch_and_tail_records() -> None:
    """验证在途冲刷期间发起关停可保留已取分片并冲刷尾部记录。"""
    first_entered = asyncio.Event()
    release_first = asyncio.Event()

    class GatedRealtime(FakeRealtime):
        """支持阻塞首个分片推送的实时客户端替身。"""

        async def publish(
            self,
            instance_id: uuid.UUID,
            items: list[dict[str, object]],
            *,
            traceparent: str | None = None,
        ) -> bool:
            """阻塞首个推送请求直至外部放行。

            Args: instance_id, items, traceparent。
            """
            if not first_entered.is_set():
                first_entered.set()
                await release_first.wait()
            return await super().publish(
                instance_id, items, traceparent=traceparent
            )

    realtime = GatedRealtime()
    publisher = ValuePublisher(
        realtime=realtime,  # type: ignore[arg-type]  # 结构相同的假件
        window_ms=10,
        max_items=1,
    )
    await publisher.start()
    publisher.record(INSTANCE, "n1", 1)
    publisher.record(INSTANCE, "n2", 2)
    await asyncio.wait_for(first_entered.wait(), timeout=2.0)

    publisher.record(OTHER, "tail", 99)
    stopping = asyncio.create_task(publisher.stop())
    await asyncio.sleep(0)
    release_first.set()
    await asyncio.wait_for(stopping, timeout=2.0)

    delivered = {
        (instance_id, item["identifier"], item["value"])
        for instance_id, items in realtime.calls
        for item in items
    }
    assert delivered == {
        (INSTANCE, "n1", 1),
        (INSTANCE, "n2", 2),
        (OTHER, "tail", 99),
    }


def test_value_publisher_record_is_synchronous_without_async_lock() -> None:
    """验证值发布器记录接口为同步方法且不持有伪异步锁。"""
    publisher = _publisher(FakeRealtime())
    assert not hasattr(publisher, "_lock")
    assert not inspect.iscoroutinefunction(publisher.record)

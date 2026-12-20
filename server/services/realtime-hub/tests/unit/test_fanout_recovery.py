"""验证订阅中断后的投递恢复、重同步关闭与慢连接淘汰契约。"""

import asyncio
import json
import uuid
from collections.abc import AsyncIterator, Sequence
from datetime import UTC, datetime
from unittest.mock import AsyncMock

import pytest
from realtime_hub.apps.channel.services import (
    Connection,
    ConnectionRegistry,
    FanoutListener,
    fanout,
)

from lib.cache import PubSub
from lib.errors import DependencyUnavailable


class RecoveringPubSub(PubSub):
    """按队列输出消息或故障以模拟恢复过程的订阅替身。"""

    def __init__(self) -> None:
        """初始化消息队列与状态同步事件。"""
        self.messages: asyncio.Queue[dict[str, object] | Exception] = (
            asyncio.Queue()
        )
        self.attempts: asyncio.Queue[None] = asyncio.Queue()
        self.delivered: asyncio.Queue[None] = asyncio.Queue()
        self.failed = asyncio.Event()
        self.finished = asyncio.Event()

    async def listen(
        self, channels: Sequence[str]
    ) -> AsyncIterator[tuple[str, dict[str, object]]]:
        """按队列内容依次产出消息或抛出模拟异常。Args: channels。"""
        assert channels == ["ch"]
        self.attempts.put_nowait(None)
        try:
            while True:
                message = await self.messages.get()
                if isinstance(message, Exception):
                    self.failed.set()
                    raise message
                yield "ch", message
                self.delivered.put_nowait(None)
        finally:
            self.finished.set()


@pytest.fixture
def fast_reconnect(monkeypatch: pytest.MonkeyPatch) -> None:
    """缩短重连退避间隔以加速恢复测试。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "RECONNECT_BASE_S", 0.001)
    monkeypatch.setattr(fanout, "RECONNECT_MAX_S", 0.002)


def make_connection(
    received: list[dict[str, object]], arrived: asyncio.Event
) -> Connection:
    """创建记录收包并触发到达事件的测试连接。Args: received, arrived。"""

    async def send(message: dict[str, object]) -> None:
        """记录发送的字典消息。Args: message。"""
        received.append(message)

    async def send_frame(frame: str) -> None:
        """解析文本帧并置位到达事件。Args: frame。"""
        received.append(json.loads(frame))
        arrived.set()

    return Connection(
        id=uuid.uuid4(),
        user_id=uuid.UUID(int=2),
        codes=frozenset(),
        expires_at=datetime(2030, 1, 1, tzinfo=UTC),
        send=send,
        send_frame=send_frame,
    )


@pytest.mark.usefixtures("fast_reconnect")
@pytest.mark.parametrize("is_midstream", [False, True])
async def test_listener_delivers_after_redis_subscription_recovers(
    is_midstream: bool,
) -> None:
    """验证订阅中断恢复后仍能正常投递后续消息。Args: is_midstream。"""
    pubsub = RecoveringPubSub()
    connections = ConnectionRegistry()
    received: list[dict[str, object]] = []
    arrived = asyncio.Event()
    connection = make_connection(received, arrived)
    await connections.add(connection)
    await connections.bind(connection.id, "test:1")
    listener = FanoutListener(
        pubsub=pubsub, connections=connections, channel="ch"
    )
    await listener.start()
    try:
        async with asyncio.timeout(2):
            if is_midstream:
                pubsub.messages.put_nowait({"topic": "test:1", "seq": 1})
                await arrived.wait()
                arrived.clear()
                received.clear()
            for _ in range(3):
                pubsub.messages.put_nowait(DependencyUnavailable("离线"))
            pubsub.messages.put_nowait({"topic": "test:1", "seq": 2})
            await arrived.wait()
            assert received == [{"topic": "test:1", "seq": 2}]
    finally:
        await listener.stop()
    assert pubsub.finished.is_set()


@pytest.mark.usefixtures("fast_reconnect")
async def test_recovery_reconnects_clients_that_missed_initial_values() -> None:
    """验证恢复期间会要求可能漏收初值的连接重连。"""
    pubsub = RecoveringPubSub()
    connections = ConnectionRegistry()
    before_outage = make_connection([], asyncio.Event())
    before_close = AsyncMock(side_effect=ConnectionResetError())
    before_outage.close = before_close
    await connections.add(before_outage)
    await connections.bind(before_outage.id, "test:1")
    listener = FanoutListener(
        pubsub=pubsub, connections=connections, channel="ch"
    )
    await listener.start()
    try:
        async with asyncio.timeout(2):
            await pubsub.attempts.get()
            pubsub.messages.put_nowait(DependencyUnavailable("离线"))
            await pubsub.attempts.get()
            assert before_close.await_args_list == [((1013,),)]
            assert await connections.get(before_outage.id) is None

            missed_initial = make_connection([], asyncio.Event())
            missed_close = AsyncMock()
            missed_initial.close = missed_close
            await connections.add(missed_initial)
            await connections.bind(missed_initial.id, "test:1")

            pubsub.messages.put_nowait({"topic": "test:1", "seq": 2})
            await pubsub.delivered.get()
            assert missed_close.await_args_list == [((1013,),)]
            assert await connections.get(missed_initial.id) is None
    finally:
        await listener.stop()


@pytest.mark.usefixtures("fast_reconnect")
async def test_persistent_outage_closes_clients_only_at_transitions() -> None:
    """验证持续故障期间仅在状态切换点关闭客户端连接。"""
    pubsub = RecoveringPubSub()
    connections = ConnectionRegistry()
    arrived = asyncio.Event()
    initial = make_connection([], asyncio.Event())
    first_close = AsyncMock()
    initial.close = first_close
    await connections.add(initial)
    listener = FanoutListener(
        pubsub=pubsub, connections=connections, channel="ch"
    )
    await listener.start()
    try:
        async with asyncio.timeout(2):
            await pubsub.attempts.get()
            pubsub.messages.put_nowait(DependencyUnavailable("离线"))
            await pubsub.attempts.get()
            first_close.assert_awaited_once_with(1013)
            assert await connections.get(initial.id) is None

            reconnecting = make_connection([], asyncio.Event())
            retry_close = AsyncMock()
            reconnecting.close = retry_close
            await connections.add(reconnecting)
            await connections.bind(reconnecting.id, "test:1")
            for _ in range(2):
                pubsub.messages.put_nowait(DependencyUnavailable("离线"))
                await pubsub.attempts.get()
            retry_close.assert_not_awaited()

            pubsub.messages.put_nowait({"topic": "test:1", "seq": 1})
            await pubsub.delivered.get()
            retry_close.assert_awaited_once_with(1013)
            assert await connections.get(reconnecting.id) is None

            received: list[dict[str, object]] = []
            recovered = make_connection(received, arrived)
            recovered_close = AsyncMock()
            recovered.close = recovered_close
            await connections.add(recovered)
            await connections.bind(recovered.id, "test:1")
            pubsub.messages.put_nowait({"topic": "test:1", "seq": 2})
            await arrived.wait()
            recovered_close.assert_not_awaited()
            retry_close.assert_awaited_once_with(1013)
            assert received == [{"topic": "test:1", "seq": 2}]
    finally:
        await listener.stop()


async def test_stopping_during_backoff_does_not_reconnect(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证退避等待期间停止监听不会触发再次重连。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "RECONNECT_BASE_S", 60)
    pubsub = RecoveringPubSub()
    pubsub.messages.put_nowait(DependencyUnavailable("离线"))
    listener = FanoutListener(
        pubsub=pubsub, connections=ConnectionRegistry(), channel="ch"
    )
    await listener.start()
    async with asyncio.timeout(1):
        await pubsub.failed.wait()
        await listener.stop()
    assert pubsub.finished.is_set()


@pytest.mark.usefixtures("fast_reconnect")
async def test_resync_removes_connection_when_close_times_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证重同步关闭超时后仍会移除连接并标记凭据变化。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "CLOSE_TIMEOUT_S", 0.05)
    pubsub = RecoveringPubSub()
    connections = ConnectionRegistry()
    hung = make_connection([], asyncio.Event())

    async def never_closes(_code: int) -> None:
        """模拟永不完成的关闭调用。Args: _code。"""
        await asyncio.Event().wait()

    hung.close = never_closes
    await connections.add(hung)
    await connections.bind(hung.id, "test:1")
    listener = FanoutListener(
        pubsub=pubsub, connections=connections, channel="ch"
    )
    await listener.start()
    try:
        async with asyncio.timeout(2):
            await pubsub.attempts.get()
            pubsub.messages.put_nowait(DependencyUnavailable("离线"))
            await pubsub.attempts.get()
        assert await connections.get(hung.id) is None
        assert await connections.subscribers("test:1") == ()
        assert hung.credential_changed.is_set()
    finally:
        await listener.stop()


@pytest.mark.usefixtures("fast_reconnect")
async def test_resync_terminates_active_writer_task_when_close_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证重同步关闭失败时会终止活跃写入任务并移除连接。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "CLOSE_TIMEOUT_S", 0.05)
    pubsub = RecoveringPubSub()
    connections = ConnectionRegistry()
    arrived = asyncio.Event()
    received: list[dict[str, object]] = []
    connection = make_connection(received, arrived)

    async def failing_close(_code: int) -> None:
        """模拟关闭连接时抛出断开异常。Args: _code。"""
        raise ConnectionResetError("连接已断开")

    connection.close = failing_close
    await connections.add(connection)
    await connections.bind(connection.id, "test:1")
    listener = FanoutListener(
        pubsub=pubsub, connections=connections, channel="ch"
    )
    await listener.start()
    try:
        async with asyncio.timeout(2):
            await pubsub.attempts.get()
            pubsub.messages.put_nowait({"topic": "test:1", "seq": 1})
            await arrived.wait()
            writer_task = listener._writers[connection.id].task
            pubsub.messages.put_nowait(DependencyUnavailable("离线"))
            await pubsub.attempts.get()
            pubsub.messages.put_nowait({"topic": "test:1", "seq": 2})
            await pubsub.delivered.get()
        assert writer_task.done()
        assert listener._writers == {}
        assert await connections.get(connection.id) is None
        assert received == [{"topic": "test:1", "seq": 1}]
    finally:
        await listener.stop()


@pytest.mark.usefixtures("fast_reconnect")
async def test_resync_signals_credential_changed_only_after_close_frame() -> (
    None
):
    """验证重同步在关闭操作完成后才发出凭据变化信号。"""
    pubsub = RecoveringPubSub()
    connections = ConnectionRegistry()
    connection = make_connection([], asyncio.Event())
    close_entered = asyncio.Event()
    allow_close_finish = asyncio.Event()
    observed_during_close: list[bool] = []

    async def controlled_close(_code: int) -> None:
        """记录关闭期间的信号状态并等待放行。Args: _code。"""
        observed_during_close.append(connection.credential_changed.is_set())
        close_entered.set()
        await allow_close_finish.wait()

    connection.close = controlled_close
    await connections.add(connection)
    await connections.bind(connection.id, "test:1")
    listener = FanoutListener(
        pubsub=pubsub, connections=connections, channel="ch"
    )
    await listener.start()
    try:
        async with asyncio.timeout(2):
            await pubsub.attempts.get()
            pubsub.messages.put_nowait(DependencyUnavailable("离线"))
            await close_entered.wait()
        assert observed_during_close == [False]
        assert not connection.credential_changed.is_set()
        allow_close_finish.set()
        async with asyncio.timeout(2):
            await connection.credential_changed.wait()
            await pubsub.attempts.get()
    finally:
        await listener.stop()

    assert connection.credential_changed.is_set()


async def test_slow_eviction_waits_for_close_frame_before_signaling_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证慢连接淘汰在关闭完成后才发出凭据变化信号。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "SEND_TIMEOUT_S", 5.0)
    monkeypatch.setattr(fanout, "MAX_PENDING_FRAMES", 1)
    pubsub = RecoveringPubSub()
    connections = ConnectionRegistry()
    slow = make_connection([], asyncio.Event())
    close_entered = asyncio.Event()
    allow_close_finish = asyncio.Event()
    observed_during_close: list[bool] = []

    async def never_drains(_frame: str) -> None:
        """模拟阻塞不消费的发送调用。Args: _frame。"""
        await asyncio.Event().wait()

    async def slow_close(_code: int) -> None:
        """记录关闭期间的信号状态并等待放行。Args: _code。"""
        observed_during_close.append(slow.credential_changed.is_set())
        close_entered.set()
        await allow_close_finish.wait()

    slow.send_frame = never_drains
    slow.close = slow_close
    await connections.add(slow)
    await connections.bind(slow.id, "test:1")
    listener = FanoutListener(
        pubsub=pubsub, connections=connections, channel="ch"
    )
    await listener.start()
    try:
        for seq in range(1, 4):
            pubsub.messages.put_nowait({"topic": "test:1", "seq": seq})
        async with asyncio.timeout(1):
            await close_entered.wait()
        assert observed_during_close == [False]
        assert not slow.credential_changed.is_set()
        allow_close_finish.set()
        async with asyncio.timeout(1):
            await slow.credential_changed.wait()
    finally:
        await listener.stop()

    assert slow.credential_changed.is_set()


async def test_stopping_during_slow_close_still_signals_credential_changed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证关停取消慢连接关闭时仍会发出凭据变化信号。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "SEND_TIMEOUT_S", 0.05)
    pubsub = RecoveringPubSub()
    connections = ConnectionRegistry()
    stalled = make_connection([], asyncio.Event())
    close_entered = asyncio.Event()

    async def never_drains(_frame: str) -> None:
        """模拟阻塞不消费的发送调用。Args: _frame。"""
        await asyncio.Event().wait()

    async def never_closes(_code: int) -> None:
        """模拟进入后永不返回的关闭调用。Args: _code。"""
        close_entered.set()
        await asyncio.Event().wait()

    stalled.send_frame = never_drains
    stalled.close = never_closes
    await connections.add(stalled)
    await connections.bind(stalled.id, "test:1")
    listener = FanoutListener(
        pubsub=pubsub, connections=connections, channel="ch"
    )
    await listener.start()
    pubsub.messages.put_nowait({"topic": "test:1", "seq": 1})
    async with asyncio.timeout(1):
        await close_entered.wait()
    assert not stalled.credential_changed.is_set()

    async with asyncio.timeout(1):
        await listener.stop()

    assert stalled.credential_changed.is_set()

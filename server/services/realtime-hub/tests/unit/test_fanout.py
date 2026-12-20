"""验证扇出监听器的主题路由、异常隔离、别名改写与慢消费者淘汰契约。"""

import asyncio
import json
import uuid
from collections.abc import AsyncIterator, Sequence
from datetime import timedelta
from typing import Any

import pytest
from realtime_hub.apps.channel.services import (
    Connection,
    ConnectionRegistry,
    FanoutListener,
    fanout,
)
from realtime_hub.apps.channel.services.fanout import encode_per_name

from lib.utils.timeutils import utcnow


class FakePubSub:
    """按预设剧本产出消息的订阅替身。"""

    def __init__(self, script: list[dict[str, Any]]) -> None:
        """保存待回放消息列表。Args: script。"""
        self._script = script

    async def listen(
        self, _channels: Sequence[str]
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        """按顺序产出剧本中的消息。Args: _channels。"""
        for item in self._script:
            yield "ch", item


def _connection(
    sink: list[dict[str, object]], *, is_broken: bool = False
) -> Connection:
    """创建记录发送消息或模拟断连的测试连接。Args: sink, is_broken。"""

    async def send(message: dict[str, object]) -> None:
        """记录字典消息。Args: message。"""
        sink.append(message)

    async def send_frame(frame: str) -> None:
        """解析文本帧或模拟断连异常。Args: frame。"""
        if is_broken:
            raise ConnectionResetError("socket 已死")
        sink.append(json.loads(frame))

    now = utcnow()
    return Connection(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        codes=frozenset(),
        expires_at=now + timedelta(minutes=15),
        send=send,
        send_frame=send_frame,
    )


async def _drain(listener: FanoutListener) -> None:
    """启动监听器等待短暂时间后停止。Args: listener。"""
    await listener.start()
    await asyncio.sleep(0.05)
    await listener.stop()


def _listener(
    script: list[dict[str, Any]], connections: ConnectionRegistry
) -> FanoutListener:
    """创建绑定预设消息剧本的扇出监听器。Args: script, connections。"""
    return FanoutListener(
        pubsub=FakePubSub(script),  # type: ignore[arg-type]  # 结构相同的假件
        connections=connections,
        channel="ch",
    )


async def test_a_message_reaches_only_that_topics_subscribers() -> None:
    """验证消息仅投递给目标主题的订阅连接。"""
    connections = ConnectionRegistry()
    wanted: list[dict[str, object]] = []
    other: list[dict[str, object]] = []
    subscriber = _connection(wanted)
    bystander = _connection(other)
    for item, topic in ((subscriber, "opcua:1"), (bystander, "opcua:2")):
        await connections.add(item)
        await connections.bind(item.id, topic)

    await _drain(_listener([{"topic": "opcua:1", "seq": 1}], connections))

    assert wanted == [{"topic": "opcua:1", "seq": 1}]
    assert other == []


async def test_a_broken_socket_does_not_stop_the_others() -> None:
    """验证单个异常连接不会阻断同主题其他订阅者收包。"""
    connections = ConnectionRegistry()
    alive: list[dict[str, object]] = []
    good = _connection(alive)
    dead = _connection([], is_broken=True)
    for item in (good, dead):
        await connections.add(item)
        await connections.bind(item.id, "opcua:1")

    await _drain(_listener([{"topic": "opcua:1", "seq": 7}], connections))

    assert alive == [{"topic": "opcua:1", "seq": 7}]


async def test_an_envelope_without_a_topic_is_skipped() -> None:
    """验证缺少主题字段的消息会被跳过而不影响后续投递。"""
    connections = ConnectionRegistry()
    sink: list[dict[str, object]] = []
    item = _connection(sink)
    await connections.add(item)
    await connections.bind(item.id, "opcua:1")

    await _drain(
        _listener([{"seq": 1}, {"topic": "opcua:1", "seq": 2}], connections)
    )

    assert sink == [{"topic": "opcua:1", "seq": 2}]


async def test_starting_twice_is_idempotent() -> None:
    """验证重复启动监听器保持幂等且不重复投递。"""
    connections = ConnectionRegistry()
    sink: list[dict[str, object]] = []
    item = _connection(sink)
    await connections.add(item)
    await connections.bind(item.id, "opcua:1")
    listener = _listener([{"topic": "opcua:1", "seq": 1}], connections)
    await listener.start()
    await listener.start()
    await asyncio.sleep(0.05)
    await listener.stop()
    assert sink == [{"topic": "opcua:1", "seq": 1}]


async def test_stopping_a_listener_that_never_started_is_safe() -> None:
    """验证停止未启动的监听器可安全返回。"""
    listener = _listener([], ConnectionRegistry())
    assert await listener.stop() is None


async def test_an_aliased_connection_sees_its_own_topic_name() -> None:
    """验证别名连接收到改写为自身别名的主题消息。"""
    connections = ConnectionRegistry()
    sink: list[dict[str, object]] = []
    item = _connection(sink)
    await connections.add(item)
    await connections.bind(item.id, "dashboard:d1", alias="public:tok-1")

    await _drain(_listener([{"topic": "dashboard:d1", "seq": 3}], connections))

    assert sink == [{"topic": "public:tok-1", "seq": 3}]


async def test_topic_revoked_control_unbinds_and_notifies_without_leaking() -> (
    None
):
    """跨副本收到 topic_revoked 后必须解绑连接并按各自别名发 unsubscribed。"""
    connections = ConnectionRegistry()
    auth_sink: list[dict[str, object]] = []
    anon_sink: list[dict[str, object]] = []
    auth_conn = _connection(auth_sink)
    anon_conn = _connection(anon_sink)
    await connections.add(auth_conn)
    await connections.add(anon_conn)
    await connections.bind(auth_conn.id, "dashboard:d1")
    await connections.bind(anon_conn.id, "dashboard:d1", alias="public:tok-1")

    script: list[dict[str, Any]] = [
        {
            "type": "system",
            "event": "topic_revoked",
            "topic": "dashboard:d1",
        },
        {"type": "data", "topic": "dashboard:d1", "seq": 1, "payload": {}},
    ]
    await _drain(_listener(script, connections))

    assert await connections.subscribers("dashboard:d1") == ()
    assert auth_sink == [
        {
            "type": "system",
            "event": "unsubscribed",
            "topic": "dashboard:d1",
            "reason": "topic_revoked",
        }
    ]
    assert anon_sink == [
        {
            "type": "system",
            "event": "unsubscribed",
            "topic": "public:tok-1",
            "reason": "topic_revoked",
        }
    ]


def _target(alias: str | None) -> Connection:
    """创建带可选别名的测试连接。Args: alias。"""
    connection = _connection([])
    if alias is not None:
        connection.aliases["dashboard:d1"] = alias
    return connection


def test_one_name_is_encoded_once_however_many_connections_hold_it() -> None:
    """验证编码结果按对外主题名分组而非按连接数重复编码。"""
    envelope = {"topic": "dashboard:d1", "seq": 7}
    targets = [_target(None), _target(None), _target("public:tok-1")]

    frames = encode_per_name(envelope, "dashboard:d1", targets)

    assert sorted(frames) == ["dashboard:d1", "public:tok-1"]


def test_an_aliased_frame_never_carries_the_real_topic() -> None:
    """验证别名编码帧不包含真实主题名。"""
    envelope = {"topic": "dashboard:d1", "seq": 7}

    frames = encode_per_name(envelope, "dashboard:d1", [_target("public:t")])

    assert "dashboard:d1" not in frames["public:t"]
    assert json.loads(frames["public:t"])["topic"] == "public:t"


def test_an_encoded_frame_is_byte_identical_to_what_send_json_would_write() -> (
    None
):
    """验证编码帧内容与紧凑 JSON 序列化结果完全一致。"""
    envelope = {"topic": "dashboard:d1", "seq": 7, "payload": {"名": "值"}}

    frames = encode_per_name(envelope, "dashboard:d1", [_target(None)])

    assert frames["dashboard:d1"] == json.dumps(envelope, separators=(",", ":"))


async def test_a_stalled_socket_is_dropped_instead_of_stalling_the_replica(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发送超时的卡顿连接被淘汰且不阻塞其他连接。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "SEND_TIMEOUT_S", 0.05)
    script = [{"topic": "test:1", "seq": 1}, {"topic": "test:1", "seq": 2}]
    connections = ConnectionRegistry()
    alive: list[dict[str, object]] = []
    good = _connection(alive)
    stalled = _connection([])
    closed: list[int] = []
    is_closed = asyncio.Event()
    is_second_delivered = asyncio.Event()
    deliver_good = good.send_frame

    async def never_drains(_frame: str) -> None:
        """模拟永久阻塞的发送。Args: _frame。"""
        await asyncio.Event().wait()

    async def close(code: int) -> None:
        """记录关闭码并置位事件。Args: code。"""
        closed.append(code)
        is_closed.set()

    async def deliver_and_count(frame: str) -> None:
        """投递消息并在收满两条后置位事件。Args: frame。"""
        await deliver_good(frame)
        if len(alive) == 2:
            is_second_delivered.set()

    good.send_frame = deliver_and_count
    stalled.send_frame = never_drains
    stalled.close = close
    for item in (good, stalled):
        await connections.add(item)
        await connections.bind(item.id, "test:1")
    listener = _listener(script, connections)

    await listener.start()
    try:
        async with asyncio.timeout(1):
            await is_second_delivered.wait()
            await is_closed.wait()
    finally:
        await listener.stop()

    assert (alive, await connections.subscribers("test:1"), closed) == (
        script,
        (good,),
        [fanout.CLOSE_TRY_AGAIN],
    )


async def test_a_briefly_stalled_socket_still_gets_its_close_frame(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证短暂阻塞恢复后的连接仍能收到关闭帧。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "SEND_TIMEOUT_S", 0.05)
    monkeypatch.setattr(fanout, "CLOSE_TIMEOUT_S", 0.05)
    connections = ConnectionRegistry()
    stalled = _connection([])
    drained = asyncio.Event()
    is_closing = asyncio.Event()
    is_closed = asyncio.Event()
    closed: list[int] = []

    async def stuck_until_drained(_frame: str) -> None:
        """等待释放事件前阻塞发送。Args: _frame。"""
        await drained.wait()

    async def close_after_drain(code: int) -> None:
        """等待释放后记录关闭码。Args: code。"""
        is_closing.set()
        await drained.wait()
        closed.append(code)
        is_closed.set()

    stalled.send_frame = stuck_until_drained
    stalled.close = close_after_drain
    await connections.add(stalled)
    await connections.bind(stalled.id, "test:1")
    listener = _listener([{"topic": "test:1", "seq": 1}], connections)

    await listener.start()
    try:
        async with asyncio.timeout(1):
            await is_closing.wait()
        await asyncio.sleep(0.2)
        drained.set()
        async with asyncio.timeout(1):
            await is_closed.wait()
    finally:
        await listener.stop()

    assert closed == [fanout.CLOSE_TRY_AGAIN]


async def test_stop_cancels_pending_slow_closes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证停止监听会取消尚未完成的慢关闭任务。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "SEND_TIMEOUT_S", 0.05)
    connections = ConnectionRegistry()
    stalled = _connection([])
    is_closing = asyncio.Event()
    cancelled: list[bool] = []

    async def never_drains(_frame: str) -> None:
        """模拟永久阻塞的发送。Args: _frame。"""
        await asyncio.Event().wait()

    async def never_closes(_code: int) -> None:
        """等待取消并记录取消状态。Args: _code。"""
        is_closing.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.append(True)
            raise

    stalled.send_frame = never_drains
    stalled.close = never_closes
    await connections.add(stalled)
    await connections.bind(stalled.id, "test:1")
    listener = _listener([{"topic": "test:1", "seq": 1}], connections)
    await listener.start()
    async with asyncio.timeout(1):
        await is_closing.wait()

    async with asyncio.timeout(1):
        await listener.stop()

    assert cancelled == [True]


async def test_a_sub_timeout_slow_consumer_does_not_block_fast_subscribers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未超时的慢消费者不会阻塞快订阅者收包。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "SEND_TIMEOUT_S", 5.0)
    script = [
        {"topic": "test:1", "seq": 1},
        {"topic": "test:1", "seq": 2},
        {"topic": "test:2", "seq": 1},
    ]
    connections = ConnectionRegistry()
    fast_frames: list[dict[str, object]] = []
    other_frames: list[dict[str, object]] = []
    fast = _connection(fast_frames)
    other = _connection(other_frames)
    slow = _connection([])
    slow_started = asyncio.Event()
    slow_release = asyncio.Event()
    fast_done = asyncio.Event()
    other_done = asyncio.Event()
    send_fast = fast.send_frame
    send_other = other.send_frame

    async def slow_send(_frame: str) -> None:
        """标记开始并阻塞等待释放。Args: _frame。"""
        slow_started.set()
        await slow_release.wait()

    async def fast_send(frame: str) -> None:
        """转发帧并在收满后置位完成事件。Args: frame。"""
        await send_fast(frame)
        if len(fast_frames) == 2:
            fast_done.set()

    async def other_send(frame: str) -> None:
        """转发帧并置位另一主题完成事件。Args: frame。"""
        await send_other(frame)
        other_done.set()

    slow.send_frame = slow_send
    fast.send_frame = fast_send
    other.send_frame = other_send
    for item, topic in ((slow, "test:1"), (fast, "test:1"), (other, "test:2")):
        await connections.add(item)
        await connections.bind(item.id, topic)
    listener = _listener(script, connections)

    await listener.start()
    try:
        async with asyncio.timeout(0.5):
            await slow_started.wait()
            await fast_done.wait()
            await other_done.wait()
    finally:
        slow_release.set()
        await listener.stop()

    assert fast_frames == [
        {"topic": "test:1", "seq": 1},
        {"topic": "test:1", "seq": 2},
    ]
    assert other_frames == [{"topic": "test:2", "seq": 1}]


async def test_overflowed_slow_consumer_is_evicted_without_blocking_fast(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证队列溢出的慢连接被淘汰且不影响快订阅者。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "SEND_TIMEOUT_S", 5.0)
    monkeypatch.setattr(fanout, "MAX_PENDING_FRAMES", 2)
    script = [{"topic": "test:1", "seq": seq} for seq in range(1, 5)]
    connections = ConnectionRegistry()
    fast_frames: list[dict[str, object]] = []
    fast = _connection(fast_frames)
    slow = _connection([])
    events: list[str] = []
    fast_done = asyncio.Event()
    slow_closed = asyncio.Event()
    send_fast = fast.send_frame

    async def slow_send(_frame: str) -> None:
        """阻塞等待取消并记录取消事件。Args: _frame。"""
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            await asyncio.sleep(0)
            events.append("writer_cancelled")
            raise

    async def slow_close(code: int) -> None:
        """记录关闭事件并置位关闭标记。Args: code。"""
        events.append(f"close:{code}")
        slow_closed.set()

    async def fast_send(frame: str) -> None:
        """转发帧并在收满后置位事件。Args: frame。"""
        await send_fast(frame)
        if len(fast_frames) == 4:
            fast_done.set()

    slow.send_frame = slow_send
    slow.close = slow_close
    fast.send_frame = fast_send
    for item in (slow, fast):
        await connections.add(item)
        await connections.bind(item.id, "test:1")
    listener = _listener(script, connections)

    await listener.start()
    try:
        async with asyncio.timeout(1):
            await fast_done.wait()
            await slow_closed.wait()
    finally:
        await listener.stop()

    assert fast_frames == script
    assert await connections.subscribers("test:1") == (fast,)
    assert slow.credential_changed.is_set()
    assert events == ["writer_cancelled", f"close:{fanout.CLOSE_TRY_AGAIN}"]


async def test_frames_within_one_connection_arrive_in_strict_fifo_order() -> (
    None
):
    """验证单连接内收到的消息保持严格先进先出顺序。"""
    total = 20
    script = [{"topic": "test:1", "seq": seq} for seq in range(1, total + 1)]
    connections = ConnectionRegistry()
    received: list[dict[str, object]] = []
    done = asyncio.Event()
    connection = _connection(received)
    base_send = connection.send_frame

    async def yielding_send(frame: str) -> None:
        """让出调度后转发帧并检查收满。Args: frame。"""
        await asyncio.sleep(0)
        await base_send(frame)
        if len(received) == total:
            done.set()

    connection.send_frame = yielding_send
    await connections.add(connection)
    await connections.bind(connection.id, "test:1")
    listener = _listener(script, connections)

    await listener.start()
    try:
        async with asyncio.timeout(2):
            await done.wait()
    finally:
        await listener.stop()

    assert [item["seq"] for item in received] == list(range(1, total + 1))


async def test_removing_a_connection_cancels_its_writer_task() -> None:
    """验证移除连接会取消其对应的写入任务。"""
    connections = ConnectionRegistry()
    received: list[dict[str, object]] = []
    delivered = asyncio.Event()
    connection = _connection(received)
    base_send = connection.send_frame

    async def notify_send(frame: str) -> None:
        """转发帧并置位到达事件。Args: frame。"""
        await base_send(frame)
        delivered.set()

    connection.send_frame = notify_send
    await connections.add(connection)
    await connections.bind(connection.id, "test:1")
    listener = _listener([{"topic": "test:1", "seq": 1}], connections)

    await listener.start()
    try:
        async with asyncio.timeout(1):
            await delivered.wait()
        writer_task = listener._writers[connection.id].task
        await connections.remove(connection.id)
        async with asyncio.timeout(1):
            await asyncio.gather(writer_task, return_exceptions=True)
        await asyncio.sleep(0)
        assert writer_task.cancelled()
        assert listener._writers == {}
        assert listener._writer_tasks == set()
    finally:
        await listener.stop()


async def test_broken_socket_is_removed_and_cleans_up_its_writer() -> None:
    """验证发送报错的连接被移除并清理对应写入任务。"""
    connections = ConnectionRegistry()
    alive: list[dict[str, object]] = []
    delivered = asyncio.Event()
    good = _connection(alive)
    dead = _connection([], is_broken=True)
    base_good = good.send_frame

    async def notify_good(frame: str) -> None:
        """转发帧并在收满两条后置位事件。Args: frame。"""
        await base_good(frame)
        if len(alive) == 2:
            delivered.set()

    good.send_frame = notify_good
    for item in (good, dead):
        await connections.add(item)
        await connections.bind(item.id, "opcua:1")
    listener = _listener(
        [{"topic": "opcua:1", "seq": 1}, {"topic": "opcua:1", "seq": 2}],
        connections,
    )

    await listener.start()
    try:
        async with asyncio.timeout(1):
            await delivered.wait()
        assert await connections.get(dead.id) is None
        assert dead.credential_changed.is_set()
        assert dead.id not in listener._writers
    finally:
        await listener.stop()

    assert alive == [
        {"topic": "opcua:1", "seq": 1},
        {"topic": "opcua:1", "seq": 2},
    ]


async def test_overflowed_consumer_without_close_port_still_evicts_cleanly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证缺少关闭回调的溢出连接仍能被干净移除。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "SEND_TIMEOUT_S", 5.0)
    monkeypatch.setattr(fanout, "MAX_PENDING_FRAMES", 1)
    script = [{"topic": "test:1", "seq": seq} for seq in range(1, 4)]
    connections = ConnectionRegistry()
    slow = _connection([])

    async def never_drains(_frame: str) -> None:
        """模拟永久阻塞的发送。Args: _frame。"""
        await asyncio.Event().wait()

    slow.send_frame = never_drains
    await connections.add(slow)
    await connections.bind(slow.id, "test:1")
    listener = _listener(script, connections)

    await _drain(listener)

    assert await connections.get(slow.id) is None
    assert listener._writers == {}
    assert listener._writer_tasks == set()
    assert listener._closing == set()


async def test_deliver_skips_connection_removed_before_writer_creation() -> (
    None
):
    """验证投递前已被移除的连接会被跳过且不创建写入任务。"""

    class VanishingRegistry(ConnectionRegistry):
        """在返回订阅快照前移除连接的注册表替身。"""

        async def subscribers(self, topic: str) -> tuple[Connection, ...]:
            """返回快照并同步移除其中连接。Args: topic。"""
            snapshot = await super().subscribers(topic)
            for item in snapshot:
                await self.remove(item.id)
            return snapshot

    connections = VanishingRegistry()
    received: list[dict[str, object]] = []
    connection = _connection(received)
    await connections.add(connection)
    await connections.bind(connection.id, "test:1")
    listener = _listener([{"topic": "test:1", "seq": 1}], connections)

    await _drain(listener)

    assert received == []
    assert listener._writers == {}
    assert listener._writer_tasks == set()


async def test_stop_cancels_all_active_writers_without_leaking() -> None:
    """验证停止监听会取消全部活跃写入任务且不残留状态。"""
    connections = ConnectionRegistry()
    stalled = _connection([])
    started = asyncio.Event()
    cancelled: list[bool] = []

    async def blocked_send(_frame: str) -> None:
        """标记开始并等待取消。Args: _frame。"""
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.append(True)
            raise

    stalled.send_frame = blocked_send
    await connections.add(stalled)
    await connections.bind(stalled.id, "test:1")
    listener = _listener([{"topic": "test:1", "seq": 1}], connections)
    await listener.start()
    async with asyncio.timeout(1):
        await started.wait()

    async with asyncio.timeout(1):
        await listener.stop()

    assert cancelled == [True]
    assert listener._writers == {}
    assert listener._writer_tasks == set()


async def test_eviction_and_error_cleanup_are_idempotent_after_removal() -> (
    None
):
    """验证连接移除后重复执行淘汰和异常清理保持幂等。"""
    connections = ConnectionRegistry()
    closed: list[int] = []
    connection = _connection([])

    async def close(code: int) -> None:
        """记录收到的关闭码。Args: code。"""
        closed.append(code)

    connection.close = close
    listener = _listener([], connections)

    await listener._evict_slow_consumer(connection, reason="queue_full")
    await listener._drop_broken_consumer(
        connection, ConnectionResetError("已断开")
    )

    assert closed == []
    assert not connection.credential_changed.is_set()


async def test_aliased_connection_receives_rewritten_topic_despite_slow_peer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证同主题慢连接不会阻断别名连接接收改写消息。Args: monkeypatch。"""
    monkeypatch.setattr(fanout, "SEND_TIMEOUT_S", 5.0)
    connections = ConnectionRegistry()
    aliased_frames: list[dict[str, object]] = []
    aliased = _connection(aliased_frames)
    slow = _connection([])
    slow_release = asyncio.Event()
    aliased_done = asyncio.Event()
    base_aliased = aliased.send_frame

    async def slow_send(_frame: str) -> None:
        """阻塞等待释放。Args: _frame。"""
        await slow_release.wait()

    async def aliased_send(frame: str) -> None:
        """转发帧并在收满两条后置位事件。Args: frame。"""
        await base_aliased(frame)
        if len(aliased_frames) == 2:
            aliased_done.set()

    slow.send_frame = slow_send
    aliased.send_frame = aliased_send
    await connections.add(slow)
    await connections.bind(slow.id, "dashboard:d1")
    await connections.add(aliased)
    await connections.bind(aliased.id, "dashboard:d1", alias="public:tok-9")
    listener = _listener(
        [
            {"topic": "dashboard:d1", "seq": 1},
            {"topic": "dashboard:d1", "seq": 2},
        ],
        connections,
    )

    await listener.start()
    try:
        async with asyncio.timeout(0.5):
            await aliased_done.wait()
    finally:
        slow_release.set()
        await listener.stop()

    assert aliased_frames == [
        {"topic": "public:tok-9", "seq": 1},
        {"topic": "public:tok-9", "seq": 2},
    ]

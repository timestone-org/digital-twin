"""消费扇出频道消息并分发给本副本订阅连接。"""

import asyncio
import contextlib
import json
import random
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, cast

from lib.cache import PubSub
from lib.logging import get_logger
from realtime_hub.apps.channel.services.connections import (
    CloseFn,
    Connection,
    ConnectionRegistry,
)

_logger = get_logger("realtime.fanout")

RECONNECT_BASE_S = 1.0  # 监听重连基础退避秒数
RECONNECT_MAX_S = 30.0  # 监听重连最大退避秒数
CLOSE_TIMEOUT_S = 1.0  # 同步关闭连接超时秒数
CLOSE_TRY_AGAIN = 1013  # 暂不可用重试关闭码
SEND_TIMEOUT_S = 2.0  # 单帧发送超时秒数
SLOW_CLOSE_TIMEOUT_S = 60.0  # 慢连接关闭超时秒数
MAX_PENDING_FRAMES = 64  # 单连接待发帧上限
CONTROL_TYPE = "system"  # 系统控制信封类型
CONTROL_EVENT_TOPIC_REVOKED = "topic_revoked"  # 主题注销控制事件名
REASON_TOPIC_REVOKED = "topic_revoked"  # 主题注销退订原因
TARGETS_KEY = "_targets"  # 内部定向连接过滤字段名


@dataclass(frozen=True)
class _ConnectionWriter:
    """描述单条连接的异步发送通道状态。"""

    queue: asyncio.Queue[str]
    task: asyncio.Task[None]


class FanoutListener:
    """监听扇出频道并将消息分发给订阅连接。"""

    def __init__(
        self, *, pubsub: PubSub, connections: ConnectionRegistry, channel: str
    ) -> None:
        """初始化扇出监听器依赖与状态。Args: pubsub, connections, channel。"""
        self._pubsub = pubsub
        self._connections = connections
        self._channel = channel
        self._task: asyncio.Task[None] | None = None
        self._retry_delay_s = RECONNECT_BASE_S
        self._needs_resync = False
        self._writers: dict[uuid.UUID, _ConnectionWriter] = {}
        self._writer_tasks: set[asyncio.Task[None]] = set()
        self._closing: set[asyncio.Task[None]] = set()

    async def start(self) -> None:
        """幂等启动扇出监听后台任务。"""
        if self._task is not None:
            return
        self._connections.add_remove_listener(self._on_connection_removed)
        self._task = asyncio.create_task(self._run(), name="realtime-fanout")

    async def stop(self) -> None:
        """停止扇出监听并清理全部发送通道。"""
        self._connections.discard_remove_listener(self._on_connection_removed)
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._writers.clear()
        writers = tuple(self._writer_tasks)
        for item in writers:
            item.cancel()
        await asyncio.gather(*writers, return_exceptions=True)
        self._writer_tasks.clear()
        closing = tuple(self._closing)
        for item in closing:
            item.cancel()
        await asyncio.gather(*closing, return_exceptions=True)
        self._closing.clear()

    async def _run(self) -> None:
        """持续监听订阅事件并在异常中断后自动重试。"""
        while True:
            try:
                await self._listen()
                return
            except Exception as error:
                _logger.warning(
                    "fanout_listen_failed",
                    "扇出监听中断，将重建订阅",
                    error_type=type(error).__name__,
                    retry_delay_s=self._retry_delay_s,
                )
                if not self._needs_resync:
                    self._needs_resync = True
                    await self._resync_clients()
                await asyncio.sleep(
                    self._retry_delay_s
                    * random.uniform(0.8, 1.2)  # noqa: S311 - 重连抖动
                )
                self._retry_delay_s = min(
                    self._retry_delay_s * 2, RECONNECT_MAX_S
                )

    async def _listen(self) -> None:
        """消费扇出频道消息并在恢复后触发客户端重订。"""
        async for _name, envelope in self._pubsub.listen([self._channel]):
            self._retry_delay_s = RECONNECT_BASE_S
            if self._needs_resync:
                await self._resync_clients()
                self._needs_resync = False
                _logger.info("fanout_recovered", "扇出监听已恢复")
            try:
                await self._deliver(envelope)
            except Exception as error:
                _logger.error(
                    "fanout_delivery_failed",
                    "扇出一条消息时失败，已跳过",
                    error_type=type(error).__name__,
                )

    async def _resync_clients(self) -> None:
        """关闭本副本当前全部连接以促使客户端重订。"""
        connections = await self._connections.all_connections()
        await asyncio.gather(
            *(
                self._close_for_resync(item, CLOSE_TIMEOUT_S)
                for item in connections
            )
        )

    async def _close_for_resync(
        self, connection: Connection, timeout_s: float
    ) -> None:
        """摘除并限时关闭需重新同步的连接。Args: connection, timeout_s。"""
        close = connection.close
        if close is None:
            return
        writer = self._pop_writer(connection.id)
        await self._connections.remove(connection.id)
        try:
            if writer is not None:
                await asyncio.gather(writer.task, return_exceptions=True)
            await _close_transport(close, timeout_s)
        finally:
            connection.credential_changed.set()

    async def _deliver(self, envelope: dict[str, Any]) -> None:
        """将扇出信封分发给本副本对应订阅连接。Args: envelope。"""
        topic = envelope.get("topic")
        if not isinstance(topic, str):
            _logger.warning(
                "fanout_envelope_without_topic", "信封里没有 topic，已跳过"
            )
            return
        if (
            envelope.get("type") == CONTROL_TYPE
            and envelope.get("event") == CONTROL_EVENT_TOPIC_REVOKED
        ):
            await self._handle_topic_revoked(topic)
            return
        targets = await self._connections.subscribers(topic)
        if not targets:
            return
        allowed = _target_ids(envelope)
        if allowed is not None:
            targets = [item for item in targets if str(item.id) in allowed]
            if not targets:
                return
        outbound = (
            {k: v for k, v in envelope.items() if k != TARGETS_KEY}
            if TARGETS_KEY in envelope
            else envelope
        )
        frames = encode_per_name(outbound, topic, targets)
        await self._enqueue_to_targets(
            topic,
            [(item, frames[item.outgoing_topic(topic)]) for item in targets],
        )

    async def _handle_topic_revoked(self, topic: str) -> None:
        """处理主题注销事件并向原订阅连接发送退订通知。Args: topic。"""
        unbound = await self._connections.unbind_topic(topic)
        if not unbound:
            return
        frame_cache: dict[str, str] = {}
        pairs: list[tuple[Connection, str]] = []
        for connection, outgoing in unbound:
            frame = frame_cache.get(outgoing)
            if frame is None:
                frame = json.dumps(
                    {
                        "type": CONTROL_TYPE,
                        "event": "unsubscribed",
                        "topic": outgoing,
                        "reason": REASON_TOPIC_REVOKED,
                    },
                    separators=(",", ":"),
                )
                frame_cache[outgoing] = frame
            pairs.append((connection, frame))
        await self._enqueue_to_targets(topic, pairs)

    async def _enqueue_to_targets(
        self, topic: str, pairs: Sequence[tuple[Connection, str]]
    ) -> None:
        """向目标连接派发帧并淘汰积压过满的连接。Args: topic, pairs。"""
        overflowed: list[Connection] = []
        for connection, frame in pairs:
            writer = self._ensure_writer(connection)
            if writer is None:
                continue
            try:
                writer.queue.put_nowait(frame)
            except asyncio.QueueFull:
                overflowed.append(connection)
        await asyncio.sleep(0)
        if not overflowed:
            return
        _logger.warning(
            "fanout_partially_delivered",
            "部分连接发送队列已满，已跳过并淘汰它们",
            topic=topic,
            targets=len(pairs),
            failed=len(overflowed),
        )
        await asyncio.gather(
            *(
                self._evict_slow_consumer(item, reason="queue_full")
                for item in overflowed
            )
        )

    def _ensure_writer(
        self, connection: Connection
    ) -> _ConnectionWriter | None:
        """获取或创建指定连接的发送通道。Args: connection。"""
        writer = self._writers.get(connection.id)
        if writer is not None:
            return writer
        if not self._connections.contains(connection.id):
            return None
        queue: asyncio.Queue[str] = asyncio.Queue(maxsize=MAX_PENDING_FRAMES)
        task = asyncio.create_task(
            self._write_loop(connection, queue),
            name=f"realtime-writer-{connection.id}",
        )
        writer = _ConnectionWriter(queue=queue, task=task)
        self._writers[connection.id] = writer
        self._writer_tasks.add(task)
        task.add_done_callback(self._writer_tasks.discard)
        return writer

    def _on_connection_removed(self, connection_id: uuid.UUID) -> None:
        """响应连接摘除事件并停止对应发送任务。Args: connection_id。"""
        self._pop_writer(connection_id)

    def _pop_writer(self, connection_id: uuid.UUID) -> _ConnectionWriter | None:
        """移除并取消指定连接的发送任务。Args: connection_id。"""
        writer = self._writers.pop(connection_id, None)
        if writer is not None and writer.task is not asyncio.current_task():
            writer.task.cancel()
        return writer

    async def _write_loop(
        self, connection: Connection, queue: asyncio.Queue[str]
    ) -> None:
        """按顺序发送连接待发帧并在异常时摘除连接。Args: connection, queue。"""
        try:
            while True:
                frame = await queue.get()
                try:
                    async with asyncio.timeout(SEND_TIMEOUT_S):
                        await connection.send_frame(frame)
                except TimeoutError:
                    await self._evict_slow_consumer(
                        connection, reason="send_timeout"
                    )
                    return
                except Exception as error:
                    await self._drop_broken_consumer(connection, error)
                    return
        finally:
            current = self._writers.get(connection.id)
            if current is not None and current.task is asyncio.current_task():
                del self._writers[connection.id]

    async def _evict_slow_consumer(
        self, connection: Connection, *, reason: str
    ) -> None:
        """摘除并安排关闭消费过慢的连接。Args: connection, reason。"""
        writer = self._pop_writer(connection.id)
        writer_task = (
            writer.task
            if writer is not None and writer.task is not asyncio.current_task()
            else None
        )
        is_removed = await self._connections.remove(connection.id)
        if not is_removed:
            return
        _logger.warning(
            "fanout_slow_consumer_dropped",
            "连接消费过慢，已摘除并关闭",
            connection_id=str(connection.id),
            reason=reason,
        )
        self._schedule_slow_close(connection, writer_task)

    async def _drop_broken_consumer(
        self, connection: Connection, error: Exception
    ) -> None:
        """摘除发送异常的失效连接。Args: connection, error。"""
        self._pop_writer(connection.id)
        is_removed = await self._connections.remove(connection.id)
        if not is_removed:
            return
        connection.credential_changed.set()
        _logger.warning(
            "fanout_connection_send_failed",
            "连接发送失败，已摘除",
            connection_id=str(connection.id),
            error_type=type(error).__name__,
        )

    def _schedule_slow_close(
        self,
        connection: Connection,
        writer_task: asyncio.Task[None] | None,
    ) -> None:
        """调度后台任务关闭慢连接。Args: connection, writer_task。"""
        close = connection.close
        if close is None:
            connection.credential_changed.set()
            return
        task = asyncio.create_task(
            _close_after_writer(
                close,
                SLOW_CLOSE_TIMEOUT_S,
                writer_task,
                connection.credential_changed,
            ),
            name=f"realtime-slow-close-{connection.id}",
        )
        self._closing.add(task)
        task.add_done_callback(self._closing.discard)


async def _close_after_writer(
    close: CloseFn,
    timeout_s: float,
    writer_task: asyncio.Task[None] | None,
    credential_changed: asyncio.Event,
) -> None:
    """在写任务结束后限时关闭连接。

    Args: close, timeout_s, writer_task, credential_changed。
    """
    try:
        if writer_task is not None and not writer_task.done():
            await asyncio.gather(writer_task, return_exceptions=True)
        await _close_transport(close, timeout_s)
    finally:
        credential_changed.set()


async def _close_transport(close: CloseFn, timeout_s: float) -> None:
    """限时发送重试关闭帧并忽略异常。Args: close, timeout_s。"""
    try:
        async with asyncio.timeout(timeout_s):
            await close(CLOSE_TRY_AGAIN)
    except Exception as error:
        _logger.warning(
            "fanout_connection_close_failed",
            "关闭失去实时同步的连接失败",
            error_type=type(error).__name__,
        )


def _target_ids(envelope: Mapping[str, Any]) -> frozenset[str] | None:
    """从内部扇出信封提取可选的定向连接标识集合。Args: envelope。"""
    raw = envelope.get(TARGETS_KEY)
    if not isinstance(raw, list):
        return None
    items = cast(list[object], raw)
    return frozenset(item for item in items if isinstance(item, str))


def encode_per_name(
    envelope: Mapping[str, Any], topic: str, targets: Sequence[Connection]
) -> dict[str, str]:
    """按目标连接的对外主题名编码信封。Args: envelope, topic, targets。"""
    frames: dict[str, str] = {}
    for connection in targets:
        name = connection.outgoing_topic(topic)
        if name not in frames:
            frames[name] = json.dumps(
                {**envelope, "topic": name}, separators=(",", ":")
            )
    return frames

"""扇出循环：收 Redis 上的消息，发给本副本持有的订阅连接。

⚠ 每个副本都收到全部消息，按主题在本地筛（理由见 settings.fanout_channel）。
⚠ 这是一条**长活的后台任务**：它的生死由 app 的启停钩子管，任务句柄必须存
强引用——`asyncio` 只持弱引用，不存的话任务可能在运行中被 GC 掉，表现是
「推送有时候到不了」，而且没有任何报错。
"""

import asyncio
import contextlib
import json
import random
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from lib.cache import PubSub
from lib.logging import get_logger
from realtime_hub.apps.channel.services.connections import (
    CloseFn,
    Connection,
    ConnectionRegistry,
)

_logger = get_logger("realtime.fanout")

RECONNECT_BASE_S = 1.0
RECONNECT_MAX_S = 30.0
CLOSE_TIMEOUT_S = 1.0
CLOSE_TRY_AGAIN = 1013
# 单条连接发一帧的上限。⚠ 对端在 TCP 层不读时 send 会一直挂到保活判死
# （约 40s），不限时的话该连接的写任务会一直挂着
SEND_TIMEOUT_S = 2.0
# 后台关闭慢连接的上限。⚠ 必须长过 uvicorn 保活判死（ping 20s + 超时 20s）：
# 对端只是卡了几秒又恢复时，保活不会断它，关闭帧放弃得早就留下一条摘了索引
# 却还连着的僵尸连接，屏上停在旧值
SLOW_CLOSE_TIMEOUT_S = 60.0
# 单条连接的待发帧队列上限。⚠ 必须有界：未达 SEND_TIMEOUT_S 的慢客户端不会
# 触发单帧超时，却会持续积压待发帧并消耗内存，满队即淘汰
MAX_PENDING_FRAMES = 64
# 跨副本控制信封：主题注销后通知所有副本解绑内存订阅
CONTROL_TYPE = "system"
CONTROL_EVENT_TOPIC_REVOKED = "topic_revoked"
REASON_TOPIC_REVOKED = "topic_revoked"


@dataclass(frozen=True)
class _ConnectionWriter:
    """单条连接的隔离发送通道：有界 FIFO 队列与独占写任务。"""

    queue: asyncio.Queue[str]
    task: asyncio.Task[None]


class FanoutListener:
    """订阅扇出频道，把消息发给本副本上订了该主题的连接。"""

    def __init__(
        self, *, pubsub: PubSub, connections: ConnectionRegistry, channel: str
    ) -> None:
        self._pubsub = pubsub
        self._connections = connections
        self._channel = channel
        self._task: asyncio.Task[None] | None = None
        self._retry_delay_s = RECONNECT_BASE_S
        self._needs_resync = False
        # 单连接隔离发送通道，按连接 ID 索引
        self._writers: dict[uuid.UUID, _ConnectionWriter] = {}
        # 全部尚未结束的写任务与后台关闭任务。⚠ 存强引用，见模块头
        self._writer_tasks: set[asyncio.Task[None]] = set()
        self._closing: set[asyncio.Task[None]] = set()

    async def start(self) -> None:
        """起后台任务。重复调用是幂等的。"""
        if self._task is not None:
            return
        self._connections.add_remove_listener(self._on_connection_removed)
        # ⚠ 存强引用，见模块头
        self._task = asyncio.create_task(self._run(), name="realtime-fanout")

    async def stop(self) -> None:
        """停后台任务、全部写任务与待关闭任务，并等它们退出。

        ⚠ 要 await 它们退出：直接 cancel 就返回的话，进程可能在 Redis 连接或
        发送协程还没收尾时就走完关停流程，日志里会留下一条没头没尾的取消异常。
        """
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
        # 后台关闭最长要等 SLOW_CLOSE_TIMEOUT_S，关停时不等它们；放在写任务
        # 之后取消，兜住写任务退出瞬间刚排入的关闭任务
        closing = tuple(self._closing)
        for item in closing:
            item.cancel()
        await asyncio.gather(*closing, return_exceptions=True)
        self._closing.clear()

    async def _run(self) -> None:
        """监听中断后退避重建订阅，直到关停取消任务。"""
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
        """消费订阅，并在恢复后促使客户端重订以获得全量帧。"""
        async for _name, envelope in self._pubsub.listen([self._channel]):
            self._retry_delay_s = RECONNECT_BASE_S
            if self._needs_resync:
                # ⚠ 恢复前新连上的客户端也可能漏过首帧，必须一起重订。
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
        """关闭本副本连接，借客户端重连触发推送方全量同步。"""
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
        """限时关闭失去同步的连接，无论成功、抛错或超时都摘除并停写任务。

        Args: connection, timeout_s。
        """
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
            # ⚠ 先送完 1013 再唤醒凭据驱动退出，否则 ASGI 先返回使对端看到 1006
            connection.credential_changed.set()

    async def _deliver(self, envelope: dict[str, Any]) -> None:
        """把一条信封非阻塞入队给本副本上订了它的连接。

        ⚠ 只做 O(1) 入队，不在扇出循环里等单连接的网络写入：未达超时的慢
        客户端若内联发送，会把整个副本所有主题的广播一起拖慢。满队连接在
        其它健康连接全部入队后再淘汰并后台关闭。

        Args: envelope。
        """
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
        frames = encode_per_name(envelope, topic, targets)
        await self._enqueue_to_targets(
            topic,
            [(item, frames[item.outgoing_topic(topic)]) for item in targets],
        )

    async def _handle_topic_revoked(self, topic: str) -> None:
        """收到主题注销广播后解绑本副本连接并入队 unsubscribed 通知。

        Args: topic。
        """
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
        overflowed: list[Connection] = []
        for connection, frame in pairs:
            writer = self._ensure_writer(connection)
            if writer is None:
                continue
            try:
                writer.queue.put_nowait(frame)
            except asyncio.QueueFull:
                overflowed.append(connection)
        # ⚠ 让出一次事件循环给各连接写任务消费队列，避免 Redis 读缓冲连吐
        # 突发帧时健康连接还没获得调度就满队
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
        """取或建一条连接的隔离写通道；连接已摘除时返回 None。

        ⚠ 建任务前同步复查注册表，避免摘除与快照投递竞争泄漏空闲写任务。

        Args: connection。
        """
        writer = self._writers.get(connection.id)
        if writer is not None:
            return writer
        if not self._connections.contains(connection.id):
            return None
        queue: asyncio.Queue[str] = asyncio.Queue(maxsize=MAX_PENDING_FRAMES)
        # ⚠ 存强引用，见模块头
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
        """连接从注册表摘除时立即取消对应写任务。

        Args: connection_id。
        """
        self._pop_writer(connection_id)

    def _pop_writer(self, connection_id: uuid.UUID) -> _ConnectionWriter | None:
        """摘掉并取消单连接写任务；若在写任务自身内调用则只摘不自取消。

        Args: connection_id。
        """
        writer = self._writers.pop(connection_id, None)
        if writer is not None and writer.task is not asyncio.current_task():
            writer.task.cancel()
        return writer

    async def _write_loop(
        self, connection: Connection, queue: asyncio.Queue[str]
    ) -> None:
        """单连接的串行发送循环：严格 FIFO，超时或发送失败即摘除连接。

        Args: connection, queue。
        """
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
        """淘汰慢连接：先摘索引停写任务，再在后台按慢关闭上限发 1013。

        ⚠ 不在当前协程里 await 关闭：close 也走同一个 socket 发送缓冲，
        会卡在同一处背压上；先摘索引让后续扇出不再投递，再由后台任务关闭。

        Args: connection, reason。
        """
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
        """发送抛非超时异常时摘除失效连接，避免后续继续向其入队。

        Args: connection, error。
        """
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
        """在后台等待已取消的写任务退出后，限时发送关闭帧。

        Args: connection, writer_task。
        """
        close = connection.close
        if close is None:
            connection.credential_changed.set()
            return
        # ⚠ 存强引用，见模块头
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
    """等写任务退出后再关底层连接，避免同 socket 并发写帧与关闭。

    Args: close, timeout_s, writer_task, credential_changed。
    """
    try:
        if writer_task is not None and not writer_task.done():
            await asyncio.gather(writer_task, return_exceptions=True)
        await _close_transport(close, timeout_s)
    finally:
        # ⚠ 等关闭帧送完再唤醒凭据驱动退出，避免 ASGI 先结束使对端看到 1006
        credential_changed.set()


async def _close_transport(close: CloseFn, timeout_s: float) -> None:
    """限时发送 1013 关闭帧；单条失败或超时只记日志，不阻塞其它连接。

    Args: close, timeout_s。
    """
    try:
        async with asyncio.timeout(timeout_s):
            await close(CLOSE_TRY_AGAIN)
    except Exception as error:
        _logger.warning(
            "fanout_connection_close_failed",
            "关闭失去实时同步的连接失败",
            error_type=type(error).__name__,
        )


def encode_per_name(
    envelope: Mapping[str, Any], topic: str, targets: Sequence[Connection]
) -> dict[str, str]:
    """按「这条连接看到的主题名」把信封各编码一次，返回名字 → 已编码的帧。

    ⚠ 一个**名字**编一次，不是一条**连接**编一次：同一份帧最多 500 个条目，
    发给一面墙上的二十块屏，逐条 `send_json` 就是同一段 JSON 序列化二十遍。
    ⚠ 但也不能全场只编一次：匿名连接订的是它自己那张票的别名，而信封上写的
    是真主题。不改名的话客户端按别名登记的处理器一条也匹配不上——连着、有
    数据、屏上全空——而且真主题就这么随帧出门了（`GrantedTopic`）。
    ⚠ 编码口径与 `WebSocket.send_json` 逐字一致（`separators=(",", ":")`、
    转义非 ASCII）：改它就是改线上帧的字节，而这一层只该省掉重复的序列化。

    Args: envelope, topic（信封上的真主题）, targets。
    """
    frames: dict[str, str] = {}
    for connection in targets:
        name = connection.outgoing_topic(topic)
        if name not in frames:
            frames[name] = json.dumps(
                {**envelope, "topic": name}, separators=(",", ":")
            )
    return frames

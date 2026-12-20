"""提供实例节点值变化的合并窗口与分批推送服务。"""

import asyncio
import contextlib
import uuid
from typing import Any

from lib.logging import current_traceparent, get_logger
from lib.utils.timeutils import utcnow
from opcua_server.apps.instance.services.realtime import RealtimeClient

_logger = get_logger("opcua.value_publisher")

_MS_PER_S = 1000  # 毫秒转秒换算因子


class ValuePublisher:
    """按实例聚合节点值变化并定时分批推送给实时中心。"""

    def __init__(
        self,
        *,
        realtime: RealtimeClient,
        window_ms: int,
        max_items: int,
    ) -> None:
        """初始化值变化发布器配置。Args: realtime, window_ms, max_items。"""
        self._revision = 0
        self._realtime = realtime
        self._window_s = window_ms / _MS_PER_S
        self._max_items = max_items
        self._pending: dict[uuid.UUID, dict[str, object]] = {}
        self._trace: dict[uuid.UUID, str] = {}
        self._lock = asyncio.Lock()
        self._stopped = asyncio.Event()
        self._task: asyncio.Task[None] | None = None

    def configure(self, revision: int, window_ms: int, max_items: int) -> None:
        """按新版本号更新合并窗口与单批上限。

        Args: revision, window_ms, max_items。
        """
        if revision > self._revision:
            self._revision = revision
            self._window_s = window_ms / _MS_PER_S
            self._max_items = max_items

    async def record(
        self, instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
        """记录一次节点值变化并覆盖同窗口内的旧值。

        Args: instance_id, identifier, value。
        """
        async with self._lock:
            self._pending.setdefault(instance_id, {})[identifier] = value
            self._trace.setdefault(instance_id, current_traceparent())

    async def start(self) -> None:
        """启动值变化定时推送循环。"""
        if self._task is not None:
            return
        self._stopped.clear()
        self._task = asyncio.create_task(self._run(), name="opcua-value-flush")

    async def stop(self) -> None:
        """停止推送循环并冲刷剩余待推送值。"""
        self._stopped.set()
        task = self._task
        self._task = None
        if task is not None:
            await task
        await self.flush()

    async def flush(self) -> None:
        """将当前待推送的节点值按实例发出。"""
        async with self._lock:
            batch = self._pending
            traces = self._trace
            self._pending = {}
            self._trace = {}
        for instance_id, values in batch.items():
            try:
                await self._publish(
                    instance_id, values, traces.get(instance_id)
                )
            except Exception as error:
                _logger.error(
                    "value_publish_failed",
                    "一个实例的值变化推送失败，其余实例照常",
                    instance_id=str(instance_id),
                    error_type=type(error).__name__,
                )

    async def _run(self) -> None:
        """按窗口周期持续触发待推送值冲刷。"""
        while not self._stopped.is_set():
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(
                    self._stopped.wait(), timeout=self._window_s
                )
            if self._stopped.is_set():
                return
            try:
                await self.flush()
            except Exception as error:
                _logger.error(
                    "value_flush_failed",
                    "冲刷值变化失败，下一轮继续",
                    error_type=type(error).__name__,
                )

    async def _publish(
        self,
        instance_id: uuid.UUID,
        values: dict[str, object],
        traceparent: str | None,
    ) -> None:
        """将单个实例的一批值分片推送至实时中心。

        Args: instance_id, values, traceparent。
        """
        items = [
            {"identifier": identifier, "value": value}
            for identifier, value in values.items()
        ]
        for shard in _shards(items, self._max_items):
            sent = await self._realtime.publish(
                instance_id, shard, traceparent=traceparent
            )
            if not sent:
                _logger.warning(
                    "value_batch_dropped",
                    "一批值变化没能推出去，客户端会看到 seq 缺口",
                    instance_id=str(instance_id),
                    items=len(shard),
                    at=utcnow().isoformat(),
                )
                return


def _shards(
    items: list[dict[str, Any]], size: int
) -> list[list[dict[str, Any]]]:
    """按指定大小将元素列表切分为多个分片。Args: items, size。"""
    return [items[start : start + size] for start in range(0, len(items), size)]

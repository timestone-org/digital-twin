"""点位索引的周期对账，嵌入在短事务之间执行。"""

import asyncio
from contextlib import suppress
from dataclasses import dataclass, field

from lib.cache import PubSub
from lib.logging import (
    bind_log_context,
    get_logger,
    new_trace_id,
    reset_log_context,
)
from platform_server.ai_client import AiClient
from platform_server.apps.collect.crud import point_semantic
from platform_server.apps.collect.services.point_embedding import (
    PointSessions,
    embed_texts,
    load_profile,
)
from platform_server.apps.collect.services.point_embedding_state import (
    WAKE_CHANNEL,
    resolve_runtime_state,
)

_logger = get_logger("platform.collect.index")
INDEX_INTERVAL_S = 5.0
ACTIVE_INTERVAL_S = 0.05
WAKE_RETRY_DELAY_S = 2.0


@dataclass
class PointIndexWorker:
    """可重入的索引消费者；条件 upsert 拦住过期结果。"""

    database: PointSessions
    ai: AiClient | None
    pubsub: PubSub | None = None
    _stopped: asyncio.Event = field(default_factory=asyncio.Event, init=False)
    _woken: asyncio.Event = field(default_factory=asyncio.Event, init=False)
    _idle: asyncio.Event = field(default_factory=asyncio.Event, init=False)

    def stop(self) -> None:
        self._stopped.set()
        self._woken.set()

    async def drain(self, timeout_s: float) -> None:
        """等待当前批次收尾；超时就放弃等待。

        ⚠ 超时不许抛：worker 的关停序列排在它后面，抛出去就不再让租约。
        Args: timeout_s。
        """
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "point_index_drain_timeout", "点位索引批次未能在宽限期内收尾"
            )

    async def run(self) -> None:
        """周期对账，不让一次失败终止后续索引；有积压时连续批处理。"""
        self._idle.set()
        wake_task = (
            asyncio.create_task(self._listen_wake())
            if self.pubsub is not None
            else None
        )
        try:
            while not self._stopped.is_set():
                self._woken.clear()
                self._idle.clear()
                context = bind_log_context(trace_id=new_trace_id())
                processed = 0
                try:
                    processed = await self.run_once()
                except Exception as error:
                    _logger.warning(
                        "point_index_batch_failed",
                        "点位索引批次失败",
                        error_type=type(error).__name__,
                    )
                finally:
                    reset_log_context(context)
                    self._idle.set()
                await self._wait_next(processed)
        finally:
            if wake_task is not None:
                wake_task.cancel()
                with suppress(asyncio.CancelledError):
                    await wake_task

    async def _wait_next(self, processed: int) -> None:
        if self._stopped.is_set():
            return
        wait_s = (
            min(ACTIVE_INTERVAL_S, INDEX_INTERVAL_S)
            if processed >= point_semantic.BATCH_SIZE
            else INDEX_INTERVAL_S
        )
        with suppress(TimeoutError):
            async with asyncio.timeout(wait_s):
                await self._woken.wait()

    async def _listen_wake(self) -> None:
        """订阅重建唤醒频道，失联时自动退避并由周期对账兜底。"""
        pubsub = self.pubsub
        if pubsub is None:
            return
        while not self._stopped.is_set():
            try:
                async for _channel, _payload in pubsub.listen((WAKE_CHANNEL,)):
                    self._woken.set()
                    if self._stopped.is_set():
                        return
            except asyncio.CancelledError:
                raise
            except Exception as error:
                _logger.warning(
                    "point_index_wake_listen_failed",
                    "点位索引唤醒订阅暂不可用，将由周期对账兜底",
                    error_type=type(error).__name__,
                )
                with suppress(TimeoutError):
                    async with asyncio.timeout(WAKE_RETRY_DELAY_S):
                        await self._stopped.wait()

    async def run_once(self) -> int:
        """对账一批，返回已计算条数；模型变更待重建时暂停。"""
        profile = await load_profile(self.ai)
        if profile is None:
            return 0
        async with self.database.session() as session:
            runtime = await resolve_runtime_state(
                session, profile, should_bootstrap=True
            )
            if runtime.is_rebuild_required or runtime.storage_signature is None:
                return 0
            storage_signature = runtime.storage_signature
            items = await point_semantic.pending(session, storage_signature)
        if not items:
            return 0
        try:
            vectors = await embed_texts(
                profile, [item.content for item in items]
            )
        except Exception:
            async with self.database.session() as session:
                await point_semantic.save_many(
                    session, items, storage_signature, [None] * len(items)
                )
            raise
        async with self.database.session() as session:
            await point_semantic.save_many(
                session, items, storage_signature, vectors
            )
        _logger.info(
            "point_index_batch_completed", "点位索引已更新", points=len(items)
        )
        return len(items)

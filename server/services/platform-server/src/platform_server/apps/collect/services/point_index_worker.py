"""提供点位语义索引的周期对账工作器。"""

import asyncio
from collections.abc import Sequence
from contextlib import AsyncExitStack, suppress
from dataclasses import dataclass, field

from sqlalchemy.ext.asyncio import AsyncSession

from lib.cache import PubSub
from lib.db import AsyncMilvusClient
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
INDEX_INTERVAL_S = 5.0  # 空闲对账间隔（秒）
ACTIVE_INTERVAL_S = 0.05  # 积压连批处理间隔（秒）
WAKE_RETRY_DELAY_S = 2.0  # 唤醒监听重连间隔（秒）


@dataclass
class PointIndexWorker:
    """执行点位语义索引对账的后台工作器。"""

    database: PointSessions
    ai: AiClient | None
    pubsub: PubSub | None = None
    vector_database: PointSessions | None = None
    vector_client: AsyncMilvusClient | None = None
    _stopped: asyncio.Event = field(default_factory=asyncio.Event, init=False)
    _woken: asyncio.Event = field(default_factory=asyncio.Event, init=False)
    _idle: asyncio.Event = field(default_factory=asyncio.Event, init=False)

    async def _open_sessions(
        self, stack: AsyncExitStack
    ) -> tuple[AsyncSession, AsyncSession]:
        """按是否分库打开关系库与向量库会话。Args: stack。"""
        session = await stack.enter_async_context(self.database.session())
        if (
            self.vector_client is not None
            or self.vector_database is None
            or self.vector_database is self.database
        ):
            return session, session
        vector_session = await stack.enter_async_context(
            self.vector_database.session()
        )
        return session, vector_session

    def stop(self) -> None:
        """请求停止索引工作器循环。"""
        self._stopped.set()
        self._woken.set()

    async def drain(self, timeout_s: float) -> None:
        """在超时宽限期内等待当前索引批次收尾。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "point_index_drain_timeout", "点位索引批次未能在宽限期内收尾"
            )

    async def run(self) -> None:
        """持续执行点位索引对账循环。"""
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
        """根据本批处理量等待下一轮对账触发。Args: processed。"""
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
        """监听重建唤醒事件以触发即时对账。"""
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

    async def _save_batch(
        self,
        items: list[point_semantic.PendingPoint],
        storage_signature: str,
        vectors: Sequence[list[float] | None],
    ) -> None:
        """按当前向量后端保存单批点位嵌入结果。

        Args: items, storage_signature, vectors。
        """
        async with AsyncExitStack() as stack:
            session, vector_session = await self._open_sessions(stack)
            if self.vector_client is not None:
                await point_semantic.save_many(
                    session,
                    items,
                    storage_signature,
                    vectors,
                    vector_client=self.vector_client,
                )
            else:
                await point_semantic.save_many(
                    session,
                    items,
                    storage_signature,
                    vectors,
                    vector_session=vector_session,
                )

    async def run_once(self) -> int:
        """执行单批点位索引对账并返回处理条数。"""
        profile = await load_profile(self.ai)
        if profile is None:
            return 0
        async with AsyncExitStack() as stack:
            session, vector_session = await self._open_sessions(stack)
            if self.vector_client is not None:
                runtime = await resolve_runtime_state(
                    session,
                    profile,
                    should_bootstrap=True,
                    vector_client=self.vector_client,
                )
            else:
                runtime = await resolve_runtime_state(
                    session,
                    profile,
                    should_bootstrap=True,
                    vector_session=vector_session,
                )
            if runtime.is_rebuild_required or runtime.storage_signature is None:
                return 0
            storage_signature = runtime.storage_signature
            if self.vector_client is not None:
                items = await point_semantic.pending(
                    session,
                    storage_signature,
                    vector_client=self.vector_client,
                )
            else:
                items = await point_semantic.pending(
                    session, storage_signature, vector_session=vector_session
                )
        if not items:
            return 0
        try:
            vectors = await embed_texts(
                profile, [item.content for item in items]
            )
        except Exception:
            await self._save_batch(
                items, storage_signature, [None] * len(items)
            )
            raise
        await self._save_batch(items, storage_signature, vectors)
        _logger.info(
            "point_index_batch_completed", "点位索引已更新", points=len(items)
        )
        return len(items)

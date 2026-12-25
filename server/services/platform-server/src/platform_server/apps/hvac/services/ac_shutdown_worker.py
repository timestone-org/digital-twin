"""关机抽取分片的消费循环，对称复用 `ac_startup_worker` 的消费与关停协议。"""

import asyncio
from functools import partial

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from lib.errors import DependencyUnavailable
from lib.logging import (
    bind_log_context,
    get_logger,
    parse_traceparent,
    reset_log_context,
)
from lib.stream import StreamEntry, StreamLike
from platform_server.apps.hvac.models import AcShutdownShard
from platform_server.apps.hvac.services import ac_dispatch, ac_startup_queue
from platform_server.apps.hvac.services.ac_shutdown_extract import (
    ShutdownExtractionContext,
    run_shutdown_shard,
)
from platform_server.apps.hvac.services.ac_shutdown_service import (
    fail_shutdown_shard,
    finalize_shutdown_if_complete,
)
from platform_server.apps.hvac.services.ac_startup_extract import (
    SHARD_RUN_EXTRACTED,
    SHARD_RUN_SKIPPED,
    ShardRun,
)
from platform_server.apps.hvac.services.ac_startup_worker import ConsumerOptions
from platform_server.apps.hvac.startups import SHARD_STATUS_PENDING

_logger = get_logger("platform.hvac.ac_shutdown_worker")


class ShutdownShardConsumer:
    """从流中消费关机分片任务、结算并确认。"""

    def __init__(
        self,
        *,
        database: Database,
        stream: StreamLike,
        context: ShutdownExtractionContext,
        options: ConsumerOptions,
    ) -> None:
        self._database = database
        self._stream = stream
        self._context = context
        self._options = options
        self._is_stopping = False
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """停止领取新消息，手头分片继续完成。"""
        self._is_stopping = True

    async def drain(self, timeout_s: float) -> None:
        """等待在途分片完成。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "ac_shutdown_worker_drain_timeout",
                "在途关机分片未能在宽限期内跑完，未确认消息将由其他副本认领",
            )

    async def run(self) -> None:
        """常驻消费循环。"""
        await self._stream.ensure_group(self._options.target)
        _logger.info(
            "ac_shutdown_worker_started",
            "关机分片消费者已就绪",
            stream=self._options.target.stream,
            group=self._options.target.group,
        )
        while not self._is_stopping:
            await self._tick()

    async def _tick(self) -> None:
        try:
            entries = await self._fetch()
        except DependencyUnavailable as error:
            _logger.warning(
                "ac_shutdown_worker_fetch_failed", "取消息失败", error=error
            )
            await asyncio.sleep(self._options.block_ms / 1000)
            return
        for entry in entries:
            if self._is_stopping:
                return
            await self._handle(entry)

    async def _fetch(self) -> list[StreamEntry]:
        options = self._options
        claimed = await self._stream.claim_stale(
            options.target,
            min_idle_ms=options.claim_idle_ms,
            count=options.prefetch,
        )
        if claimed:
            return claimed
        return await self._stream.read_group(
            options.target, count=options.prefetch, block_ms=options.block_ms
        )

    async def _handle(self, entry: StreamEntry) -> None:
        """处理单条关机分片任务消息并按落库与收尾结果确认。Args: entry。"""
        self._idle.clear()
        message = ac_startup_queue.decode(entry.fields)
        token = bind_log_context(
            trace_id=parse_traceparent(entry.fields.get("traceparent"))
        )
        try:
            if message is None:
                _logger.error(
                    "ac_shutdown_message_unreadable",
                    "读不懂的关机队列消息，直接确认丢弃",
                    entry_id=entry.entry_id,
                )
            elif not await ac_dispatch.process_delivery(
                self._database,
                ac_dispatch.ConsumerDelivery(
                    message.dispatch_id,
                    entry.entry_id,
                    entry.fields,
                    ac_dispatch.SHUTDOWN_SHARD,
                    self._options.shard_timeout_s,
                ),
                partial(_is_pending, message),
                partial(self._process, message),
            ) or not await self._finalize(message):
                return
            await self._stream.ack(self._options.target, entry.entry_id)
        finally:
            reset_log_context(token)
            self._idle.set()

    async def _process(self, message: ac_startup_queue.ShardMessage) -> bool:
        """执行单个关机分片任务并在失败时落库，返回是否已达终态。

        Args: message。
        """
        try:
            async with asyncio.timeout(self._options.shard_timeout_s):
                run = await run_shutdown_shard(
                    self._database, self._context, message
                )
                self._log_run(message, run)
            return True
        except TimeoutError as error:
            timeout_s = self._options.shard_timeout_s
            reason = str(error) or f"关机分片抽取超过 {timeout_s:.0f} 秒被掐断"
            return await self._record_failure(message, reason=reason)
        except Exception as error:
            _logger.error(
                "ac_shutdown_shard_error",
                "关机分片抽取抛出异常",
                batch_id=str(message.batch_id),
                month=message.month,
                error=error,
            )
            reason = str(error) or type(error).__name__
            return await self._record_failure(message, reason=reason)

    @staticmethod
    def _log_run(message: ac_startup_queue.ShardMessage, run: ShardRun) -> None:
        """按关机分片执行结果输出对应级别日志。Args: message, run。"""
        common = {"batch_id": str(message.batch_id), "month": message.month}
        if run.outcome == SHARD_RUN_EXTRACTED:
            _logger.info(
                "ac_shutdown_shard_done",
                "关机分片抽取完成",
                episode_count=run.episode_count,
                **common,
            )
        elif run.outcome == SHARD_RUN_SKIPPED:
            _logger.warning(
                "ac_shutdown_shard_skipped",
                "关机批次已不在跑，分片跳过",
                reason=run.reason,
                **common,
            )
        else:
            _logger.warning(
                "ac_shutdown_shard_orphaned",
                "关机分片所属批次已不存在，消息丢弃",
                reason=run.reason,
                **common,
            )

    async def _record_failure(
        self, message: ac_startup_queue.ShardMessage, *, reason: str
    ) -> bool:
        """记录关机分片失败状态并返回是否成功落库。Args: message, reason。"""
        try:
            async with self._database.session() as session:
                await fail_shutdown_shard(session, message, reason=reason)
            return True
        except Exception as error:
            _logger.error(
                "ac_shutdown_shard_failure_unrecorded",
                "关机分片失败状态未能落库",
                error=error,
            )
            return False

    async def _finalize(self, message: ac_startup_queue.ShardMessage) -> bool:
        """尝试触发关机批次收尾并返回是否成功。Args: message。"""
        try:
            async with self._database.session() as session:
                await finalize_shutdown_if_complete(session, message.batch_id)
            return True
        except Exception as error:
            _logger.error(
                "ac_shutdown_batch_finalize_failed",
                "关机批次收尾失败",
                batch_id=str(message.batch_id),
                error=error,
            )
            return False


async def _is_pending(
    message: ac_startup_queue.ShardMessage, session: AsyncSession
) -> bool:
    found = await session.scalar(
        select(AcShutdownShard.id).where(
            AcShutdownShard.batch_id == message.batch_id,
            AcShutdownShard.month == message.month,
            AcShutdownShard.status == SHARD_STATUS_PENDING,
        )
    )
    return found is not None

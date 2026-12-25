"""开机抽取分片任务消费循环，语义见 docs/agents/runtime-resilience.md §5。"""

import asyncio
from dataclasses import dataclass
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
from lib.stream import StreamEntry, StreamGroup, StreamLike
from platform_server.apps.hvac.models import AcStartupShard
from platform_server.apps.hvac.services import ac_dispatch, ac_startup_queue
from platform_server.apps.hvac.services.ac_startup_extract import (
    SHARD_RUN_EXTRACTED,
    SHARD_RUN_SKIPPED,
    ExtractionContext,
    ShardRun,
    run_shard,
)
from platform_server.apps.hvac.services.ac_startup_service import (
    fail_shard,
    finalize_if_complete,
)
from platform_server.apps.hvac.startups import SHARD_STATUS_PENDING

_logger = get_logger("platform.hvac.ac_startup_worker")


@dataclass(frozen=True)
class ConsumerOptions:
    """分片消费循环的运行参数配置。"""

    target: StreamGroup
    prefetch: int
    block_ms: int
    claim_idle_ms: int
    shard_timeout_s: float


class ShardConsumer:
    """开机抽取分片任务消费者。"""

    def __init__(
        self,
        *,
        database: Database,
        stream: StreamLike,
        context: ExtractionContext,
        options: ConsumerOptions,
    ) -> None:
        """初始化分片任务消费者。Args: database, stream, context, options。"""
        self._database = database
        self._stream = stream
        self._context = context
        self._options = options
        self._is_stopping = False
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """通知消费循环停止接收新消息。"""
        self._is_stopping = True

    async def drain(self, timeout_s: float) -> None:
        """等待当前正在处理的分片任务结束或超时。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "ac_startup_worker_drain_timeout",
                "在途分片未能在宽限期内跑完，未确认的消息会被重新认领",
            )

    async def run(self) -> None:
        """启动常驻消费循环直至收到停止信号。"""
        await self._stream.ensure_group(self._options.target)
        _logger.info(
            "ac_startup_worker_started",
            "分片消费者已就绪",
            stream=self._options.target.stream,
            group=self._options.target.group,
        )
        while not self._is_stopping:
            await self._tick()

    async def _tick(self) -> None:
        """拉取并处理一批分片任务消息。"""
        try:
            entries = await self._fetch()
        except DependencyUnavailable as error:
            _logger.warning(
                "ac_startup_worker_fetch_failed", "取消息失败", error=error
            )
            await asyncio.sleep(self._options.block_ms / 1000)
            return
        for entry in entries:
            if self._is_stopping:
                return
            await self._handle(entry)

    async def _fetch(self) -> list[StreamEntry]:
        """获取待处理的分片任务消息列表。"""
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
        """处理单条分片任务消息并按结果确认。Args: entry。"""
        self._idle.clear()
        message = ac_startup_queue.decode(entry.fields)
        token = bind_log_context(
            trace_id=parse_traceparent(entry.fields.get("traceparent"))
        )
        try:
            if message is None:
                _logger.error(
                    "ac_startup_message_unreadable",
                    "读不懂的队列消息，直接确认丢弃",
                    entry_id=entry.entry_id,
                )
            elif not await ac_dispatch.process_delivery(
                self._database,
                ac_dispatch.ConsumerDelivery(
                    message.dispatch_id,
                    entry.entry_id,
                    entry.fields,
                    ac_dispatch.SHARD,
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
        """执行单个分片任务并在失败时落库，返回是否已达终态。Args: message。"""
        try:
            async with asyncio.timeout(self._options.shard_timeout_s):
                await self._run_one(message)
            return True
        except TimeoutError as error:
            timeout_s = self._options.shard_timeout_s
            reason = str(error) or f"分片抽取超过 {timeout_s:.0f} 秒被掐断"
            return await self._record_failure(message, reason=reason)
        except Exception as error:
            _logger.error(
                "ac_startup_shard_error",
                "分片抽取抛出异常",
                batch_id=str(message.batch_id),
                month=message.month,
                error=error,
            )
            reason = str(error) or type(error).__name__
            return await self._record_failure(message, reason=reason)

    async def _run_one(self, message: ac_startup_queue.ShardMessage) -> None:
        """运行分片抽取并记录运行结果日志。Args: message。"""
        run = await run_shard(self._database, self._context, message)
        self._log_run(message, run)

    @staticmethod
    def _log_run(message: ac_startup_queue.ShardMessage, run: ShardRun) -> None:
        """按分片执行结果记录对应级别日志。Args: message, run。"""
        common = {
            "batch_id": str(message.batch_id),
            "month": message.month,
        }
        if run.outcome == SHARD_RUN_EXTRACTED:
            _logger.info(
                "ac_startup_shard_done",
                "分片抽取完成",
                episode_count=run.episode_count,
                **common,
            )
        elif run.outcome == SHARD_RUN_SKIPPED:
            _logger.warning(
                "ac_startup_shard_skipped",
                "批次已不在跑，分片跳过",
                reason=run.reason,
                **common,
            )
        else:
            _logger.warning(
                "ac_startup_shard_orphaned",
                "分片所属的批次已不存在，消息丢弃",
                reason=run.reason,
                **common,
            )

    async def _record_failure(
        self, message: ac_startup_queue.ShardMessage, *, reason: str
    ) -> bool:
        """记录分片任务失败原因并返回是否成功落库。Args: message, reason。"""
        try:
            async with self._database.session() as session:
                await fail_shard(session, message, reason=reason)
            return True
        except Exception as error:
            _logger.error(
                "ac_startup_shard_failure_unrecorded",
                "分片失败状态未能落库",
                error=error,
            )
            return False

    async def _finalize(self, message: ac_startup_queue.ShardMessage) -> bool:
        """尝试触发批次收尾并返回是否成功。Args: message。"""
        try:
            async with self._database.session() as session:
                await finalize_if_complete(session, message.batch_id)
            return True
        except Exception as error:
            _logger.error(
                "ac_startup_batch_finalize_failed",
                "批次收尾失败",
                batch_id=str(message.batch_id),
                error=error,
            )
            return False


async def _is_pending(
    message: ac_startup_queue.ShardMessage, session: AsyncSession
) -> bool:
    """判断分片记录是否仍处于待处理状态。Args: message, session。"""
    found = await session.scalar(
        select(AcStartupShard.id).where(
            AcStartupShard.batch_id == message.batch_id,
            AcStartupShard.month == message.month,
            AcStartupShard.status == SHARD_STATUS_PENDING,
        )
    )
    return found is not None

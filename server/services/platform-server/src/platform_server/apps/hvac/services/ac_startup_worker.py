"""开机抽取分片任务消费循环，语义见 docs/agents/runtime-resilience.md §5。"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import DependencyUnavailable
from lib.logging import get_logger
from platform_server.apps.hvac.models import AcStartupShard
from platform_server.apps.hvac.services import ac_dispatch, ac_startup_queue
from platform_server.apps.hvac.services._shard_worker_base import (
    BaseShardConsumer,
    ConsumerOptions,
    is_shard_pending,
)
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

__all__ = ["ConsumerOptions", "ShardConsumer"]

_logger = get_logger("platform.hvac.ac_startup_worker")


class ShardConsumer(BaseShardConsumer[ExtractionContext]):
    """开机抽取分片任务消费者。"""

    @property
    def _dispatch_kind(self) -> str:
        """返回开机分片任务的投递种类标识。"""
        return ac_dispatch.SHARD

    async def _check_pending(
        self, message: ac_startup_queue.ShardMessage, session: AsyncSession
    ) -> bool:
        """动态委托模块级待处理判定函数。Args: message, session。"""
        return await _is_pending(message, session)

    async def _run_shard(
        self, message: ac_startup_queue.ShardMessage
    ) -> ShardRun:
        """执行单条开机分片抽取任务。Args: message。"""
        return await run_shard(self._database, self._context, message)

    async def _fail_shard(
        self,
        session: AsyncSession,
        message: ac_startup_queue.ShardMessage,
        *,
        reason: str,
    ) -> None:
        """写入开机分片失败状态与原因。Args: session, message, reason。"""
        await fail_shard(session, message, reason=reason)

    async def _finalize_batch(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> None:
        """在开机批次全部分片完成后触发收尾切换。Args: session, batch_id。"""
        await finalize_if_complete(session, batch_id)

    def _timeout_reason(self, timeout_s: float) -> str:
        """构造开机分片超时说明。Args: timeout_s。"""
        return f"分片抽取超过 {timeout_s:.0f} 秒被掐断"

    def _on_drain_timeout(self) -> None:
        """记录开机分片排空超时告警。"""
        _logger.warning(
            "ac_startup_worker_drain_timeout",
            "在途分片未能在宽限期内跑完，未确认的消息会被重新认领",
        )

    def _on_started(self) -> None:
        """记录开机分片消费者就绪日志。"""
        _logger.info(
            "ac_startup_worker_started",
            "分片消费者已就绪",
            stream=self._options.target.stream,
            group=self._options.target.group,
        )

    def _on_fetch_failed(self, error: DependencyUnavailable) -> None:
        """记录开机分片消息拉取失败告警。Args: error。"""
        _logger.warning(
            "ac_startup_worker_fetch_failed", "取消息失败", error=error
        )

    def _on_unreadable(self, entry_id: str) -> None:
        """记录不可解析开机分片消息错误。Args: entry_id。"""
        _logger.error(
            "ac_startup_message_unreadable",
            "读不懂的队列消息，直接确认丢弃",
            entry_id=entry_id,
        )

    def _on_shard_error(
        self, message: ac_startup_queue.ShardMessage, error: Exception
    ) -> None:
        """记录开机分片执行异常错误。Args: message, error。"""
        _logger.error(
            "ac_startup_shard_error",
            "分片抽取抛出异常",
            batch_id=str(message.batch_id),
            month=message.month,
            error=error,
        )

    def _on_shard_run(
        self, message: ac_startup_queue.ShardMessage, run: ShardRun
    ) -> None:
        """按开机分片执行结果记录对应级别日志。Args: message, run。"""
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

    def _on_failure_unrecorded(self, error: Exception) -> None:
        """记录开机分片失败状态未落库错误。Args: error。"""
        _logger.error(
            "ac_startup_shard_failure_unrecorded",
            "分片失败状态未能落库",
            error=error,
        )

    def _on_finalize_failed(
        self, message: ac_startup_queue.ShardMessage, error: Exception
    ) -> None:
        """记录开机批次收尾失败错误。Args: message, error。"""
        _logger.error(
            "ac_startup_batch_finalize_failed",
            "批次收尾失败",
            batch_id=str(message.batch_id),
            error=error,
        )


async def _is_pending(
    message: ac_startup_queue.ShardMessage, session: AsyncSession
) -> bool:
    """判断分片记录是否仍处于待处理状态。Args: message, session。"""
    return await is_shard_pending(AcStartupShard, message, session)

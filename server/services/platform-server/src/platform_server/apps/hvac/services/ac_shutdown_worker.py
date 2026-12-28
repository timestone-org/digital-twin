"""关机抽取分片的消费循环，对称复用 `ac_startup_worker` 的消费与关停协议。"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import DependencyUnavailable
from lib.logging import get_logger
from platform_server.apps.hvac.models import AcShutdownShard
from platform_server.apps.hvac.services import ac_dispatch, ac_startup_queue
from platform_server.apps.hvac.services._shard_worker_base import (
    BaseShardConsumer,
    ConsumerOptions,
    is_shard_pending,
)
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

__all__ = ["ConsumerOptions", "ShutdownShardConsumer"]

_logger = get_logger("platform.hvac.ac_shutdown_worker")


class ShutdownShardConsumer(BaseShardConsumer[ShutdownExtractionContext]):
    """从流中消费关机分片任务、结算并确认。"""

    @property
    def _dispatch_kind(self) -> str:
        """返回关机分片任务的投递种类标识。"""
        return ac_dispatch.SHUTDOWN_SHARD

    async def _check_pending(
        self, message: ac_startup_queue.ShardMessage, session: AsyncSession
    ) -> bool:
        """动态委托模块级关机分片待处理判定函数。Args: message, session。"""
        return await _is_pending(message, session)

    async def _run_shard(
        self, message: ac_startup_queue.ShardMessage
    ) -> ShardRun:
        """执行单条关机分片抽取任务。Args: message。"""
        return await run_shutdown_shard(self._database, self._context, message)

    async def _fail_shard(
        self,
        session: AsyncSession,
        message: ac_startup_queue.ShardMessage,
        *,
        reason: str,
    ) -> None:
        """写入关机分片失败状态与原因。Args: session, message, reason。"""
        await fail_shutdown_shard(session, message, reason=reason)

    async def _finalize_batch(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> None:
        """在关机批次全部分片完成后触发收尾切换。Args: session, batch_id。"""
        await finalize_shutdown_if_complete(session, batch_id)

    def _timeout_reason(self, timeout_s: float) -> str:
        """构造关机分片超时说明。Args: timeout_s。"""
        return f"关机分片抽取超过 {timeout_s:.0f} 秒被掐断"

    def _on_drain_timeout(self) -> None:
        """记录关机分片排空超时告警。"""
        _logger.warning(
            "ac_shutdown_worker_drain_timeout",
            "在途关机分片未能在宽限期内跑完，未确认消息将由其他副本认领",
        )

    def _on_started(self) -> None:
        """记录关机分片消费者就绪日志。"""
        _logger.info(
            "ac_shutdown_worker_started",
            "关机分片消费者已就绪",
            stream=self._options.target.stream,
            group=self._options.target.group,
        )

    def _on_fetch_failed(self, error: DependencyUnavailable) -> None:
        """记录关机分片消息拉取失败告警。Args: error。"""
        _logger.warning(
            "ac_shutdown_worker_fetch_failed", "取消息失败", error=error
        )

    def _on_unreadable(self, entry_id: str) -> None:
        """记录不可解析关机分片消息错误。Args: entry_id。"""
        _logger.error(
            "ac_shutdown_message_unreadable",
            "读不懂的关机队列消息，直接确认丢弃",
            entry_id=entry_id,
        )

    def _on_shard_error(
        self, message: ac_startup_queue.ShardMessage, error: Exception
    ) -> None:
        """记录关机分片执行异常错误。Args: message, error。"""
        _logger.error(
            "ac_shutdown_shard_error",
            "关机分片抽取抛出异常",
            batch_id=str(message.batch_id),
            month=message.month,
            error=error,
        )

    def _on_shard_run(
        self, message: ac_startup_queue.ShardMessage, run: ShardRun
    ) -> None:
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

    def _on_failure_unrecorded(self, error: Exception) -> None:
        """记录关机分片失败状态未落库错误。Args: error。"""
        _logger.error(
            "ac_shutdown_shard_failure_unrecorded",
            "关机分片失败状态未能落库",
            error=error,
        )

    def _on_finalize_failed(
        self, message: ac_startup_queue.ShardMessage, error: Exception
    ) -> None:
        """记录关机批次收尾失败错误。Args: message, error。"""
        _logger.error(
            "ac_shutdown_batch_finalize_failed",
            "关机批次收尾失败",
            batch_id=str(message.batch_id),
            error=error,
        )


async def _is_pending(
    message: ac_startup_queue.ShardMessage, session: AsyncSession
) -> bool:
    """判断关机分片记录是否仍处于待处理状态。Args: message, session。"""
    return await is_shard_pending(AcShutdownShard, message, session)

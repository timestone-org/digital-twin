"""空调开关机分片任务消费循环共享基类与待处理分片判定。"""

import asyncio
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass
from functools import partial

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from lib.errors import DependencyUnavailable
from lib.logging import (
    bind_log_context,
    parse_traceparent,
    reset_log_context,
)
from lib.stream import StreamEntry, StreamGroup, StreamLike
from platform_server.apps.hvac.models import AcShutdownShard, AcStartupShard
from platform_server.apps.hvac.services import ac_dispatch, ac_startup_queue
from platform_server.apps.hvac.services.ac_startup_extract import ShardRun
from platform_server.apps.hvac.startups import SHARD_STATUS_PENDING

type ShardModelType = type[AcStartupShard] | type[AcShutdownShard]


@dataclass(frozen=True)
class ConsumerOptions:
    """分片消费循环的运行参数配置。"""

    target: StreamGroup
    prefetch: int
    block_ms: int
    claim_idle_ms: int
    shard_timeout_s: float


async def is_shard_pending(
    shard_model: ShardModelType,
    message: ac_startup_queue.ShardMessage,
    session: AsyncSession,
) -> bool:
    """判断指定分片记录是否仍处于待处理状态。

    Args: shard_model, message, session。
    """
    found = await session.scalar(
        select(shard_model.id).where(
            shard_model.batch_id == message.batch_id,
            shard_model.month == message.month,
            shard_model.status == SHARD_STATUS_PENDING,
        )
    )
    return found is not None


class BaseShardConsumer[ContextT](ABC):
    """分片任务流消费者通用基类。"""

    def __init__(
        self,
        *,
        database: Database,
        stream: StreamLike,
        context: ContextT,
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
            self._on_drain_timeout()

    async def run(self) -> None:
        """启动常驻消费循环直至收到停止信号。"""
        await self._stream.ensure_group(self._options.target)
        self._on_started()
        while not self._is_stopping:
            await self._tick()

    async def _tick(self) -> None:
        """拉取并处理一批分片任务消息。"""
        try:
            entries = await self._fetch()
        except DependencyUnavailable as error:
            self._on_fetch_failed(error)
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
                self._on_unreadable(entry.entry_id)
            elif not await ac_dispatch.process_delivery(
                self._database,
                ac_dispatch.ConsumerDelivery(
                    message.dispatch_id,
                    entry.entry_id,
                    entry.fields,
                    self._dispatch_kind,
                    self._options.shard_timeout_s,
                ),
                partial(self._check_pending, message),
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
            reason = str(error) or self._timeout_reason(
                self._options.shard_timeout_s
            )
            return await self._record_failure(message, reason=reason)
        except Exception as error:
            self._on_shard_error(message, error)
            reason = str(error) or type(error).__name__
            return await self._record_failure(message, reason=reason)

    async def _run_one(self, message: ac_startup_queue.ShardMessage) -> None:
        """运行分片抽取并记录运行结果日志。Args: message。"""
        run = await self._run_shard(message)
        self._on_shard_run(message, run)

    async def _record_failure(
        self, message: ac_startup_queue.ShardMessage, *, reason: str
    ) -> bool:
        """记录分片任务失败原因并返回是否成功落库。Args: message, reason。"""
        try:
            async with self._database.session() as session:
                await self._fail_shard(session, message, reason=reason)
            return True
        except Exception as error:
            self._on_failure_unrecorded(error)
            return False

    async def _finalize(self, message: ac_startup_queue.ShardMessage) -> bool:
        """尝试触发批次收尾并返回是否成功。Args: message。"""
        try:
            async with self._database.session() as session:
                await self._finalize_batch(session, message.batch_id)
            return True
        except Exception as error:
            self._on_finalize_failed(message, error)
            return False

    @property
    @abstractmethod
    def _dispatch_kind(self) -> str:
        """返回投递追踪使用的任务种类标识。"""

    @abstractmethod
    async def _check_pending(
        self, message: ac_startup_queue.ShardMessage, session: AsyncSession
    ) -> bool:
        """判断分片记录是否处于待处理状态。Args: message, session。"""

    @abstractmethod
    async def _run_shard(
        self, message: ac_startup_queue.ShardMessage
    ) -> ShardRun:
        """执行单条分片抽取任务。Args: message。"""

    @abstractmethod
    async def _fail_shard(
        self,
        session: AsyncSession,
        message: ac_startup_queue.ShardMessage,
        *,
        reason: str,
    ) -> None:
        """写入分片失败状态与原因。Args: session, message, reason。"""

    @abstractmethod
    async def _finalize_batch(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> None:
        """在批次全部分片完成后触发收尾切换。Args: session, batch_id。"""

    @abstractmethod
    def _timeout_reason(self, timeout_s: float) -> str:
        """构造分片超时的默认失败说明。Args: timeout_s。"""

    @abstractmethod
    def _on_drain_timeout(self) -> None:
        """记录排空宽限期超时告警。"""

    @abstractmethod
    def _on_started(self) -> None:
        """记录消费者就绪日志。"""

    @abstractmethod
    def _on_fetch_failed(self, error: DependencyUnavailable) -> None:
        """记录消息拉取失败告警。Args: error。"""

    @abstractmethod
    def _on_unreadable(self, entry_id: str) -> None:
        """记录不可解析消息丢弃错误。Args: entry_id。"""

    @abstractmethod
    def _on_shard_error(
        self, message: ac_startup_queue.ShardMessage, error: Exception
    ) -> None:
        """记录分片执行抛出异常日志。Args: message, error。"""

    @abstractmethod
    def _on_shard_run(
        self, message: ac_startup_queue.ShardMessage, run: ShardRun
    ) -> None:
        """按分片执行结果记录对应级别日志。Args: message, run。"""

    @abstractmethod
    def _on_failure_unrecorded(self, error: Exception) -> None:
        """记录分片失败状态落库失败错误。Args: error。"""

    @abstractmethod
    def _on_finalize_failed(
        self, message: ac_startup_queue.ShardMessage, error: Exception
    ) -> None:
        """记录批次收尾失败错误。Args: message, error。"""

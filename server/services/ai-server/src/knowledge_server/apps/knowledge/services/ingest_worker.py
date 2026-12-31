"""提供文档摄取队列任务的消费调度、租期维护与收场处理能力。"""

import asyncio
import uuid
from dataclasses import dataclass

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud.session_route import (
    paired_session_factory,
)
from knowledge_server.apps.knowledge.errors import RecordedIngestFailure
from knowledge_server.apps.knowledge.services import ingest_queue
from knowledge_server.apps.knowledge.services.ingest_pipeline import (
    IngestDeps,
    IngestFailed,
    ingest,
    mark_failed,
)
from knowledge_server.apps.knowledge.services.sources import SourceUnavailable
from lib.db import AsyncMilvusClient, Database
from lib.logging import (
    bind_log_context,
    get_logger,
    parse_traceparent,
    reset_log_context,
)
from lib.stream import StreamEntry, StreamGroup, StreamLike

_logger = get_logger("knowledge.ingest_worker")

RENEW_DIVISOR = 3  # 续期周期除数
MIN_RENEW_INTERVAL_S = 0.01  # 最小续期间隔秒数
DEFERRED_REASON = "原件暂时取不到，稍后自动重试"  # 原件暂不可用提示


class _OwnershipLost(RuntimeError):
    """消息无法由当前消费者继续安全持有时抛出的异常。"""


@dataclass(frozen=True)
class ConsumerOptions:
    """摄取消费循环的运行参数配置。"""

    target: StreamGroup
    block_ms: int = 5_000
    batch: int = 1
    timeout_s: float = 30 * 60
    claim_idle_ms: int = 5 * 60 * 1000


class IngestConsumer:
    """从队列消费并执行文档摄取任务。"""

    def __init__(
        self,
        *,
        stream: StreamLike,
        database: Database,
        deps: IngestDeps,
        options: ConsumerOptions,
        vector_database: Database | None = None,
        milvus_client: AsyncMilvusClient | None = None,
    ) -> None:
        """初始化摄取消费者。

        Args: stream, database, deps, options, vector_database, milvus_client。
        """
        self._stream = stream
        self._database = database
        self._milvus_client = milvus_client
        self._vector_database: Database | None = (
            None if milvus_client is not None else (vector_database or database)
        )
        self._deps = deps
        self._options = options
        self._is_stopping = False
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """请求停止拉取新任务。"""
        self._is_stopping = True

    async def drain(self, timeout_s: float) -> None:
        """等待当前在途任务结束或超时。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "knowledge_ingest_drain_timeout",
                "在途摄取未能在宽限期内跑完，未确认的消息会被重新认领",
            )

    async def run(self) -> None:
        """持续消费并处理队列中的摄取任务。"""
        await self.start_consuming()
        while not self._is_stopping:
            await self.consume_batch()

    async def start_consuming(self) -> None:
        """确保目标消费组就绪。"""
        await self._stream.ensure_group(self._options.target)
        _logger.info("knowledge_ingest_started", "摄取消费者已启动")

    async def consume_batch(self, poll_ms: int | None = None) -> None:
        """拉取并处理一批摄取任务。Args: poll_ms。"""
        entries = await self._taken(poll_ms)
        for entry in entries:
            await self._handle_guarded(entry)

    async def _handle_guarded(self, entry: StreamEntry) -> None:
        """保护性执行单条任务并记录异常。Args: entry。"""
        try:
            await self._handle(entry)
        except Exception as error:
            _logger.error(
                "knowledge_ingest_handle_failed",
                "摄取任务收场失败，未确认，会被重新认领",
                entry_id=entry.entry_id,
                error=error,
            )

    async def _taken(self, poll_ms: int | None = None) -> list[StreamEntry]:
        """拉取一批待处理或超时未确认的任务。Args: poll_ms。"""
        try:
            stale = await self._stream.claim_stale(
                self._options.target,
                min_idle_ms=self._options.claim_idle_ms,
                count=self._options.batch,
            )
            if stale:
                return stale
            return await self._stream.read_group(
                self._options.target,
                count=self._options.batch,
                block_ms=self._options.block_ms if poll_ms is None else poll_ms,
            )
        except Exception as error:
            _logger.error(
                "knowledge_ingest_read_failed", "取摄取任务失败", error=error
            )
            await asyncio.sleep(self._options.block_ms / 1000)
            return []

    async def _handle(self, entry: StreamEntry) -> None:
        """解码并分派单条摄取任务消息。Args: entry。"""
        self._idle.clear()
        token = bind_log_context(
            trace_id=parse_traceparent(entry.fields.get("traceparent"))
        )
        try:
            message = ingest_queue.decode(entry.fields)
            if message is None:
                _logger.warning(
                    "knowledge_ingest_unreadable",
                    "读不懂的摄取任务，丢弃",
                    entry_id=entry.entry_id,
                )
                await self._ack_owned(entry)
                return
            await self._run_one(message.document_id, message.generation, entry)
        finally:
            reset_log_context(token)
            self._idle.set()

    async def _run_one(
        self,
        document_id: uuid.UUID,
        generation: uuid.UUID | None,
        entry: StreamEntry,
    ) -> None:
        """在持有租期期间执行摄取任务并处理确认。

        Args: document_id, generation, entry。
        """
        try:
            await self._touch(entry)
        except _OwnershipLost as error:
            _logger.warning(
                "knowledge_ingest_ownership_lost",
                "摄取任务开工前已失去所有权，未执行且不确认",
                entry_id=entry.entry_id,
                error=error,
            )
            return
        work = asyncio.create_task(
            self._finish(document_id, generation, entry),
            name=f"ingest-work-{entry.entry_id}",
        )
        renewal = asyncio.create_task(
            self._renew(entry), name=f"ingest-renew-{entry.entry_id}"
        )
        try:
            done, _pending = await asyncio.wait(
                (work, renewal), return_when=asyncio.FIRST_COMPLETED
            )
            if renewal in done:
                work.cancel()
                await asyncio.gather(work, return_exceptions=True)
                await self._report_lost(renewal, entry)
                return
            should_ack = await work
            renewal.cancel()
            await asyncio.gather(renewal, return_exceptions=True)
            if should_ack:
                await self._ack_owned(entry)
        finally:
            work.cancel()
            renewal.cancel()
            await asyncio.gather(work, renewal, return_exceptions=True)

    async def _finish(
        self,
        document_id: uuid.UUID,
        generation: uuid.UUID | None,
        entry: StreamEntry,
    ) -> bool:
        """在超时预算内执行摄取并返回是否确认消息。

        Args: document_id, generation, entry。
        """
        try:
            async with asyncio.timeout(self._options.timeout_s):
                await ingest(
                    paired_session_factory(
                        self._database,
                        self._vector_database,
                        milvus_client=self._milvus_client,
                    ),
                    self._deps,
                    document_id,
                    generation,
                )
        except TimeoutError:
            await self._fail(document_id, generation, "摄取总耗时超过上限")
        except SourceUnavailable as error:
            _logger.warning(
                "knowledge_ingest_deferred",
                "上游此刻拿不到，这条稍后重新认领",
                entry_id=entry.entry_id,
                error=error,
            )
            await self._defer(document_id, generation)
            return False
        except RecordedIngestFailure:
            return True
        except IngestFailed as error:
            await self._fail(document_id, generation, str(error))
        except Exception as error:
            _logger.error(
                "knowledge_ingest_crashed",
                "摄取异常，已记失败并确认不再重投",
                entry_id=entry.entry_id,
                error=error,
            )
            await self._fail(document_id, generation, "摄取时出了意料之外的错")
        return True

    async def _report_lost(
        self, renewal: asyncio.Task[None], entry: StreamEntry
    ) -> None:
        """记录任务续期中断原因。Args: renewal, entry。"""
        try:
            await renewal
        except _OwnershipLost as error:
            _logger.warning(
                "knowledge_ingest_ownership_lost",
                "摄取任务无法续期，已停止且不确认",
                entry_id=entry.entry_id,
                error=error,
            )

    async def _renew(self, entry: StreamEntry) -> None:
        """在任务执行期间周期性续期。Args: entry。"""
        interval_s = max(
            MIN_RENEW_INTERVAL_S,
            self._options.claim_idle_ms / 1000 / RENEW_DIVISOR,
        )
        while True:
            await asyncio.sleep(interval_s)
            await self._touch(entry)

    async def _touch(self, entry: StreamEntry) -> None:
        """刷新单条任务的所有权租期。Args: entry。"""
        try:
            is_kept = await self._stream.touch(
                self._options.target, entry.entry_id
            )
        except Exception as error:
            raise _OwnershipLost("摄取任务续期请求失败") from error
        if not is_kept:
            raise _OwnershipLost("摄取任务所有权已经转移")

    async def _fail(
        self, document_id: uuid.UUID, generation: uuid.UUID | None, reason: str
    ) -> None:
        """将文档标记为摄取失败。Args: document_id, generation, reason。"""
        await mark_failed(
            self._database.session, document_id, reason, generation
        )

    async def _defer(
        self, document_id: uuid.UUID, generation: uuid.UUID | None
    ) -> None:
        """将文档退回待处理并记录暂缓原因。Args: document_id, generation。"""
        try:
            async with self._database.session() as session:
                await crud.document.mark_deferred(
                    session, document_id, generation, DEFERRED_REASON
                )
        except Exception as error:
            _logger.warning(
                "knowledge_ingest_defer_failed",
                "没能把这份文档退回待处理，稍后重新认领时再试",
                error=error,
            )

    async def _ack_owned(self, entry: StreamEntry) -> None:
        """仅在仍持有所有权时确认任务消息。Args: entry。"""
        try:
            acked = await self._stream.ack_if_owned(
                self._options.target, entry.entry_id
            )
        except Exception as error:
            _logger.warning(
                "knowledge_ingest_ack_failed",
                "摄取任务确认失败，会被重新认领",
                entry_id=entry.entry_id,
                error=error,
            )
            return
        if not acked:
            _logger.warning(
                "knowledge_ingest_ack_ownership_lost",
                "确认前消息所有权已转移，未确认",
                entry_id=entry.entry_id,
            )


class IngestStreams:
    """协调多条摄取队列流的交替消费与停机。"""

    def __init__(
        self, regular: IngestConsumer, versions: IngestConsumer, poll_ms: int
    ) -> None:
        """初始化多流摄取调度器。Args: regular, versions, poll_ms。"""
        self._poll_ms = max(1, poll_ms // 2)
        self._consumers = (regular, versions)
        self._is_stopping = False

    async def run(self) -> None:
        """启动并持续交替消费各队列流。"""
        for consumer in self._consumers:
            await consumer.start_consuming()
        while not self._is_stopping:
            for consumer in self._consumers:
                if self._is_stopping:
                    return
                await consumer.consume_batch(self._poll_ms)

    def stop(self) -> None:
        """停止所有受管消费者的任务拉取。"""
        self._is_stopping = True
        for consumer in self._consumers:
            consumer.stop()

    async def drain(self, timeout_s: float) -> None:
        """等待所有受管消费者的在途任务结束。Args: timeout_s。"""
        await asyncio.gather(
            *(consumer.drain(timeout_s) for consumer in self._consumers)
        )

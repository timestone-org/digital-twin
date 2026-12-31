"""提供后台整库重嵌任务执行与活动索引切换能力。"""

import asyncio
import math
import uuid
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud import reembedding as jobs
from knowledge_server.apps.knowledge.crud import source_records
from knowledge_server.apps.knowledge.models import KnowledgeBase, ReembeddingJob
from knowledge_server.apps.knowledge.services.embedding import SnapshotEmbedder
from knowledge_server.apps.knowledge.services.embedding.space import model_label
from knowledge_server.apps.knowledge.services.ingest_pipeline import Sessions
from lib.logging import bind_log_context, get_logger, reset_log_context
from lib.logging.trace import new_span_id, new_trace_id, parse_traceparent
from lib.utils.timeutils import utcnow
from llmcore.embedding_snapshot import EmbeddingBatch

_logger = get_logger("knowledge.reembedding")
BATCH_TIMEOUT_S = 60.0  # 单批处理默认超时秒数
LEASE_SECONDS = 90  # 任务默认租约秒数
BATCH_TIMEOUT_HEADROOM_S = 30.0  # 整批超时预留秒数
LEASE_HEADROOM_SECONDS = 30  # 租约时长预留秒数
POLL_SECONDS = 1.0  # 空闲等待间隔秒数


def reembedding_timeouts(embedding_timeout_s: float) -> tuple[float, int]:
    """根据单批嵌入超时计算整批时限与租约时长。

    Args: embedding_timeout_s。
    """
    batch_timeout_s = max(
        BATCH_TIMEOUT_S, float(embedding_timeout_s) + BATCH_TIMEOUT_HEADROOM_S
    )
    lease_seconds = max(
        LEASE_SECONDS,
        math.ceil(batch_timeout_s) + LEASE_HEADROOM_SECONDS,
    )
    return batch_timeout_s, lease_seconds


SOURCE_RECOVERIES_PER_TICK = 8  # 单轮来源恢复上限
MOVED = "库内容在重嵌期间发生了变化，请重新预览"  # 库内容变化提示
CONTENDED = "原文行正在被占用或已改变，本次未切换，请重新预览"  # 内容冲突提示
SWITCHED = "目标嵌入空间已改变，请重新预览"  # 嵌入空间变更提示
# 向量生成失败提示
FAILED_BATCH = "目标模型未能返回本批全部向量，已保留当前索引"


@dataclass(frozen=True)
class Work:
    """封装单批重嵌任务的执行上下文。"""

    job: uuid.UUID
    base: uuid.UUID
    token: uuid.UUID
    target: str
    dimensions: int
    trace: str


def _finish(
    session: AsyncSession,
    job: ReembeddingJob,
    error: str | None,
    prior: tuple[str | None, uuid.UUID | None] = (None, None),
) -> None:
    """记录重嵌任务终态与审计信息。Args: session, job, error, prior。"""
    job.status = "failed" if error else "succeeded"
    job.error_message = error
    job.finished_at = utcnow()
    job.lease_expires_at = None
    job.lease_token = None
    jobs.add_audit(
        session,
        job,
        jobs.AuditActor(
            job.requested_by,
            job.requested_ip,
            parse_traceparent(job.traceparent) or "",
            *prior,
        ),
        job.status,
    )


@dataclass(frozen=True)
class ReembeddingSteps:
    """提供单批重嵌任务的处理与清理步骤。"""

    sessions: Sessions
    embedder: SnapshotEmbedder
    refresh: Callable[[], Awaitable[object]]
    batch_size: int
    batch_timeout_s: float = BATCH_TIMEOUT_S
    lease_seconds: int = LEASE_SECONDS

    async def run_one(self) -> bool:
        """认领并执行单批重嵌任务。"""
        async with self.sessions() as session:
            claimed = await jobs.claim(session, self.lease_seconds)
            if claimed is None:
                return False
            row, lease_token = claimed
            work = Work(
                row.id,
                row.base_id,
                lease_token,
                row.target_space_id,
                row.target_dimensions,
                row.traceparent,
            )
        token = bind_log_context(
            trace_id=parse_traceparent(work.trace), span_id=new_span_id()
        )
        try:
            try:
                async with asyncio.timeout(self.batch_timeout_s):
                    await self._process(work)
            except TimeoutError:
                await self._fail(work, FAILED_BATCH)
        finally:
            reset_log_context(token)
        return True

    async def cleanup(self) -> None:
        """分批清理已结束业务对应的暂存数据。"""
        async with self.sessions() as session:
            await jobs.sweep(session, self.batch_size)

    async def _process(self, work: Work) -> None:
        """校验模型目录并完成单批数据的向量生成与写入。Args: work。"""
        try:
            await self.refresh()
        except Exception:
            await self._fail(work, "未能核实最新的模型目录，已保留当前索引")
            return
        batch = await self._read(work)
        if not batch:
            return
        try:
            answer = await self.embedder.embed_batch(
                [body for _, body in batch]
            )
        except Exception as error:
            _logger.warning(
                "reembedding_model_failed",
                "重嵌模型未完成本批",
                reason=type(error).__name__,
            )
            await self._fail(work, FAILED_BATCH)
            return
        await self._write(work, batch, answer)

    async def _owned(
        self, session: AsyncSession, work: Work
    ) -> tuple[KnowledgeBase, ReembeddingJob] | None:
        """核验任务归属及库与目标空间状态。Args: session, work。"""
        base = await jobs.lock_base(session, work.base)
        job = await jobs.owns(session, work.base, work.job, work.token)
        if base is None or job is None:
            return None
        space = self.embedder.space
        if (base.content_revision or 0) != job.expected_revision:
            _finish(session, job, MOVED)
            return None
        if work.dimensions != await jobs.index_dimensions(
            session, work.dimensions
        ):
            _finish(
                session, job, "任务与数据库向量列的维数不符，已保留当前索引"
            )
            return None
        if space is None or space.identity != work.target:
            _finish(session, job, SWITCHED)
            return None
        return base, job

    async def _read(self, work: Work) -> list[tuple[uuid.UUID, str]]:
        """读取待重嵌批次或在完成时发布并切换活动索引。Args: work。"""
        async with self.sessions() as session:
            owned = await self._owned(session, work)
            if owned is None:
                return []
            base, job = owned
            rows = await jobs.remaining(session, job, self.batch_size)
            if rows:
                return rows
            source = await jobs.corpus(session, base.id)
            actual = await jobs.count_vectors(
                session, job.id, job.target_dimensions
            )
            if (
                source.unready
                or source.documents != job.total_documents
                or source.chunks != job.total_chunks
                or actual != job.total_chunks
            ):
                _finish(session, job, MOVED)
            else:
                if not await jobs.deferred_are_writable(session, base.id):
                    _finish(session, job, CONTENDED)
                    return []
                async with session.begin_nested() as publication:
                    await jobs.complete_deferred_documents(session, base.id)
                    if not await source_records.publish_ready(session, base.id):
                        await publication.rollback()
                        _finish(session, job, CONTENDED)
                        return []
                prior = (
                    base.embedding_space_id,
                    base.active_embedding_generation_id,
                )
                job.completed_chunks = actual
                base.active_embedding_generation_id = job.id
                base.embedding_space_id = job.target_space_id
                base.embedding_model = model_label(job.target_model)
                base.dimensions = job.target_dimensions
                _finish(session, job, None, prior)
            return []

    async def _write(
        self,
        work: Work,
        batch: list[tuple[uuid.UUID, str]],
        answer: EmbeddingBatch,
    ) -> None:
        """校验并写入当前批次生成的向量结果。Args: work, batch, answer。"""
        async with self.sessions() as session:
            found = await self._owned(session, work)
            if found is None:
                return
            _, job = found
            if (
                answer.identity != work.target
                or answer.model != job.target_model
            ):
                _finish(session, job, SWITCHED)
                return
            if len(batch) != len(answer.vectors) or any(
                len(v) != work.dimensions for v in answer.vectors
            ):
                _finish(session, job, FAILED_BATCH)
                return
            rows = [
                (item[0], vector)
                for item, vector in zip(batch, answer.vectors, strict=True)
            ]
            if not await jobs.chunks_are_referenceable(
                session, work.base, [chunk for chunk, _ in rows]
            ):
                _finish(session, job, CONTENDED)
                return
            await jobs.put_vectors(session, job.id, rows)
            actual = await jobs.count_vectors(
                session, job.id, job.target_dimensions
            )
            if actual > job.total_chunks:
                _finish(session, job, MOVED)
                return
            job.completed_chunks = actual
            job.lease_token = None
            job.lease_expires_at = None

    async def _fail(self, work: Work, reason: str) -> None:
        """在仍持有任务时将任务标记为失败。Args: work, reason。"""
        async with self.sessions() as session:
            job = await jobs.owns(session, work.base, work.job, work.token)
            if job is not None:
                _finish(session, job, reason)


class ReembeddingConsumer:
    """提供重嵌任务的持续消费与停机收尾能力。"""

    def __init__(
        self,
        steps: ReembeddingSteps,
        recover_sources: Callable[[], Awaitable[bool]] | None = None,
    ) -> None:
        """初始化重嵌任务消费者。Args: steps, recover_sources。"""
        self._steps = steps
        self._source_recovery = recover_sources
        self._next_source_check = 0.0
        self._stop = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()
        self._cleanup_at = 0.0

    async def run(self) -> None:
        """持续执行重嵌任务消费与来源恢复。"""
        while not self._stop.is_set():
            self._idle.clear()
            try:
                await self._recover_source_version()
                worked = await self._steps.run_one()
                now = asyncio.get_running_loop().time()
                if not worked and now >= self._cleanup_at:
                    self._cleanup_at = now + 60.0
                    await self._steps.cleanup()
            except Exception as error:
                _logger.warning(
                    "reembedding_worker_unavailable",
                    "重嵌数据库暂不可用",
                    reason=type(error).__name__,
                )
                worked = False
            finally:
                self._idle.set()
            if not worked:
                with suppress(TimeoutError):
                    await asyncio.wait_for(self._stop.wait(), POLL_SECONDS)

    async def _recover_source_version(self) -> None:
        """按周期接续处理待恢复的来源版本。"""
        now = asyncio.get_running_loop().time()
        if self._source_recovery is None or now < self._next_source_check:
            return
        self._next_source_check = now + POLL_SECONDS
        token = bind_log_context(trace_id=new_trace_id(), span_id=new_span_id())
        try:
            for _ in range(SOURCE_RECOVERIES_PER_TICK):
                if not await self._source_recovery():
                    break
        except Exception as error:
            _logger.warning(
                "source_version_recovery_unavailable",
                "来源版本暂时无法接续",
                reason=type(error).__name__,
            )
        finally:
            reset_log_context(token)

    def stop(self) -> None:
        """请求停止重嵌任务消费。"""
        self._stop.set()

    async def drain(self, timeout_s: float) -> None:
        """在指定时限内等待当前处理批次结束。Args: timeout_s。"""
        if not self._idle.is_set():
            with suppress(TimeoutError):
                await asyncio.wait_for(self._idle.wait(), timeout_s)

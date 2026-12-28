"""空调开关机历史预测补全任务的入队、分块执行与 worker 消费循环共享基类。"""

import asyncio
import uuid
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import (
    bind_log_context,
    current_traceparent,
    new_trace_id,
    parse_traceparent,
    reset_log_context,
)
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import PredictionKey, room_crud
from platform_server.apps.hvac.errors import ModelBatchMissing, ModelNotReady
from platform_server.apps.hvac.models import (
    AcShutdownBatch,
    AcShutdownEpisode,
    AcShutdownPrediction,
    AcShutdownPredictionBackfill,
    AcStartupBatch,
    AcStartupEpisode,
    AcStartupPrediction,
    AcStartupPredictionBackfill,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_FAILED,
    BACKFILL_STATUS_QUEUED,
    BACKFILL_STATUS_SUCCEEDED,
    PREDICTION_SOURCE_RECORDED,
)

CHUNK_SIZE = 32  # 单次推理与提交的事件分块大小
LEASE_SECONDS = 180  # 补全任务执行租约时长（秒）
POLL_SECONDS = 3.0  # 队列空闲时的轮询间隔（秒）
MAX_ERROR = 500  # 失败原因落库最大字符数

type BackfillBatch = AcStartupBatch | AcShutdownBatch
type BackfillEpisode = AcStartupEpisode | AcShutdownEpisode
type BackfillPrediction = AcStartupPrediction | AcShutdownPrediction
type BackfillJob = AcStartupPredictionBackfill | AcShutdownPredictionBackfill


class SyncHistoryFn[ActiveT](Protocol):
    """在业务事务内按已解析生效模型同步房间时间线的回调协议。"""

    async def __call__(
        self,
        session: AsyncSession,
        room_id: uuid.UUID,
        *,
        actor: str,
        timezone: str,
        resolved: ActiveT,
    ) -> object:
        """同步房间模型时间线。

        Args: session, room_id, actor, timezone, resolved。
        """
        ...


class BuildBackfillJobFn[JobT: BackfillJob](Protocol):
    """构造持久化历史预测补全任务行的回调协议。"""

    def __call__(
        self,
        *,
        room_id: uuid.UUID,
        batch_id: uuid.UUID,
        status: str,
        should_recompute_backfilled: bool,
        requested_by: str,
        traceparent: str | None,
    ) -> JobT:
        """构造补全任务实体。

        Args: room_id, batch_id, status, should_recompute_backfilled,
            requested_by, traceparent。
        """
        ...


class EnqueuedLogFn(Protocol):
    """记录补全任务入队日志的回调协议。"""

    def __call__(
        self,
        room_id: uuid.UUID,
        job_id: uuid.UUID,
        *,
        should_recompute_backfilled: bool,
    ) -> None:
        """记录入队日志。

        Args: room_id, job_id, should_recompute_backfilled。
        """
        ...


@dataclass(frozen=True)
class PreparedBackfill[ActiveT, EpisodeT: BackfillEpisode]:
    """补全任务初始化阶段解析出的房间、模型与待处理事件切片。"""

    room_id: uuid.UUID
    active: ActiveT
    candidates: tuple[EpisodeT, ...]
    skipped: int


@dataclass(frozen=True)
class BackfillEnqueueRequest:
    """登记历史预测补全任务所需的入队请求参数。"""

    room_id: uuid.UUID
    should_recompute_backfilled: bool
    requested_by: str
    timezone: str


@dataclass(frozen=True)
class BackfillEnqueueSpec[ActiveT, JobT: BackfillJob]:
    """参数化历史预测补全入队校验与落库的依赖钩子。"""

    find_active: Callable[[AsyncSession, uuid.UUID], Awaitable[JobT | None]]
    find_current_batch: Callable[
        [AsyncSession, uuid.UUID], Awaitable[BackfillBatch | None]
    ]
    resolve_active: Callable[
        [AsyncSession, uuid.UUID, str], Awaitable[ActiveT | None]
    ]
    sync_history: SyncHistoryFn[ActiveT]
    build_job: BuildBackfillJobFn[JobT]
    commit: Callable[[AsyncSession], Awaitable[None]]
    on_enqueued: EnqueuedLogFn
    in_progress_error: Callable[[str], Exception]
    in_progress_message: str
    batch_missing_message: str
    model_not_ready_message: str


@dataclass(frozen=True)
class BackfillRunSpec[
    ActiveT,
    EpisodeT: BackfillEpisode,
    ResolvedT,
    PredictionT: BackfillPrediction,
    JobT: BackfillJob,
]:
    """参数化历史预测补全分块执行的依赖钩子。"""

    get_job: Callable[[AsyncSession, uuid.UUID], Awaitable[JobT | None]]
    resolve_active: Callable[
        [AsyncSession, uuid.UUID, str], Awaitable[ActiveT | None]
    ]
    list_episodes: Callable[
        [AsyncSession, uuid.UUID], Awaitable[list[EpisodeT]]
    ]
    partition: Callable[[list[EpisodeT], bool], tuple[list[EpisodeT], int]]
    score_chunk: Callable[
        [ActiveT, tuple[EpisodeT, ...]],
        Awaitable[dict[PredictionKey, ResolvedT]],
    ]
    episode_key: Callable[[EpisodeT], PredictionKey]
    to_prediction_row: Callable[
        [uuid.UUID, PredictionKey, ResolvedT], PredictionT
    ]
    update_episode_prediction: Callable[
        [AsyncSession, uuid.UUID, PredictionT], Awaitable[int | bool]
    ]
    upsert_predictions: Callable[
        [AsyncSession, Sequence[PredictionT]], Awaitable[None]
    ]
    on_succeeded: Callable[[JobT], None]
    on_failed: Callable[[JobT, str], None]
    model_not_ready_message: str


def partition_backfill_episodes[EpisodeT: BackfillEpisode](
    rows: list[EpisodeT],
    *,
    should_recompute_backfilled: bool,
    has_prediction: Callable[[EpisodeT], bool],
) -> tuple[list[EpisodeT], int]:
    """区分待补全事件与跳过事件，recorded 记录始终跳过。

    Args: rows, should_recompute_backfilled, has_prediction。
    """
    candidates: list[EpisodeT] = []
    skipped = 0
    for row in rows:
        if row.prediction_source == PREDICTION_SOURCE_RECORDED or (
            has_prediction(row) and not should_recompute_backfilled
        ):
            skipped += 1
        else:
            candidates.append(row)
    return candidates, skipped


async def enqueue_backfill_job[ActiveT, JobT: BackfillJob](
    session: AsyncSession,
    request: BackfillEnqueueRequest,
    spec: BackfillEnqueueSpec[ActiveT, JobT],
) -> JobT:
    """校验房间、当前批次与生效模型后登记一条补全任务并提交。

    Args: session, request, spec。
    """
    await room_crud.require_and_lock(session, request.room_id)
    if await spec.find_active(session, request.room_id) is not None:
        raise spec.in_progress_error(spec.in_progress_message)
    batch = await spec.find_current_batch(session, request.room_id)
    if batch is None:
        raise ModelBatchMissing(spec.batch_missing_message)
    active = await spec.resolve_active(
        session, request.room_id, request.timezone
    )
    if active is None:
        raise ModelNotReady(spec.model_not_ready_message)
    await spec.sync_history(
        session,
        request.room_id,
        actor=request.requested_by,
        timezone=request.timezone,
        resolved=active,
    )
    job = spec.build_job(
        room_id=request.room_id,
        batch_id=batch.id,
        status=BACKFILL_STATUS_QUEUED,
        should_recompute_backfilled=request.should_recompute_backfilled,
        requested_by=request.requested_by,
        traceparent=current_traceparent(),
    )
    session.add(job)
    await session.flush()
    await spec.commit(session)
    spec.on_enqueued(
        request.room_id,
        job.id,
        should_recompute_backfilled=request.should_recompute_backfilled,
    )
    return job


async def execute_backfill_job[
    ActiveT,
    EpisodeT: BackfillEpisode,
    ResolvedT,
    PredictionT: BackfillPrediction,
    JobT: BackfillJob,
](
    sessions: Sessions,
    *,
    timezone: str,
    job_id: uuid.UUID,
    spec: BackfillRunSpec[ActiveT, EpisodeT, ResolvedT, PredictionT, JobT],
) -> JobT | None:
    """按块执行一条历史预测补全任务，分块提交并更新进度与租约。

    Args: sessions, timezone, job_id, spec。
    """
    try:
        prepared = await _prepare_job(sessions, timezone, job_id, spec)
        if prepared is None:
            return None
        await _execute_chunks(sessions, job_id, prepared, spec)
        return await _finish_job(sessions, job_id, spec)
    except Exception as error:
        return await _fail_job(sessions, job_id, error, spec)


async def _prepare_job[
    ActiveT,
    EpisodeT: BackfillEpisode,
    ResolvedT,
    PredictionT: BackfillPrediction,
    JobT: BackfillJob,
](
    sessions: Sessions,
    timezone: str,
    job_id: uuid.UUID,
    spec: BackfillRunSpec[ActiveT, EpisodeT, ResolvedT, PredictionT, JobT],
) -> PreparedBackfill[ActiveT, EpisodeT] | None:
    """初始化补全任务统计、候选事件列表与续约时间。

    Args: sessions, timezone, job_id, spec。
    """
    async with sessions.session() as session:
        job = await spec.get_job(session, job_id)
        if job is None:
            return None
        active = await spec.resolve_active(session, job.room_id, timezone)
        if active is None:
            raise ModelNotReady(spec.model_not_ready_message)
        rows = await spec.list_episodes(session, job.batch_id)
        candidates, skipped = spec.partition(
            rows, job.should_recompute_backfilled
        )
        job.total_count = len(candidates)
        job.processed_count = 0
        job.predicted_count = 0
        job.unavailable_count = 0
        job.skipped_count = skipped
        job.lease_until = utcnow() + timedelta(seconds=LEASE_SECONDS)
        await session.flush()
        return PreparedBackfill(
            room_id=job.room_id,
            active=active,
            candidates=tuple(candidates),
            skipped=skipped,
        )


async def _execute_chunks[
    ActiveT,
    EpisodeT: BackfillEpisode,
    ResolvedT,
    PredictionT: BackfillPrediction,
    JobT: BackfillJob,
](
    sessions: Sessions,
    job_id: uuid.UUID,
    prepared: PreparedBackfill[ActiveT, EpisodeT],
    spec: BackfillRunSpec[ActiveT, EpisodeT, ResolvedT, PredictionT, JobT],
) -> None:
    """分块推理并逐块落库补全结果。

    Args: sessions, job_id, prepared, spec。
    """
    for start in range(0, len(prepared.candidates), CHUNK_SIZE):
        chunk = prepared.candidates[start : start + CHUNK_SIZE]
        scored = await spec.score_chunk(prepared.active, chunk)
        await _persist_chunk(
            sessions, job_id, prepared.room_id, chunk, scored, spec
        )


async def _persist_chunk[
    ActiveT,
    EpisodeT: BackfillEpisode,
    ResolvedT,
    PredictionT: BackfillPrediction,
    JobT: BackfillJob,
](
    sessions: Sessions,
    job_id: uuid.UUID,
    room_id: uuid.UUID,
    chunk: tuple[EpisodeT, ...],
    scored: dict[PredictionKey, ResolvedT],
    spec: BackfillRunSpec[ActiveT, EpisodeT, ResolvedT, PredictionT, JobT],
) -> None:
    """将单个事件分块的预测结果写入事件表、留存表并续约任务进度。

    Args: sessions, job_id, room_id, chunk, scored, spec。
    """
    predicted = 0
    unavailable = 0
    skipped = 0
    durable: list[PredictionT] = []
    async with sessions.session() as session:
        for episode in chunk:
            key = spec.episode_key(episode)
            resolved = scored.get(key)
            if resolved is None:
                unavailable += 1
                continue
            row = spec.to_prediction_row(room_id, key, resolved)
            updated = await spec.update_episode_prediction(
                session, episode.id, row
            )
            if updated:
                predicted += 1
                durable.append(row)
            else:
                skipped += 1
        if durable:
            await spec.upsert_predictions(session, durable)
        job = await spec.get_job(session, job_id)
        if job is not None:
            job.processed_count += len(chunk)
            job.predicted_count += predicted
            job.unavailable_count += unavailable
            job.skipped_count += skipped
            job.lease_until = utcnow() + timedelta(seconds=LEASE_SECONDS)
            await session.flush()


async def _finish_job[
    ActiveT,
    EpisodeT: BackfillEpisode,
    ResolvedT,
    PredictionT: BackfillPrediction,
    JobT: BackfillJob,
](
    sessions: Sessions,
    job_id: uuid.UUID,
    spec: BackfillRunSpec[ActiveT, EpisodeT, ResolvedT, PredictionT, JobT],
) -> JobT | None:
    """将补全任务标记为成功并触发完成日志回调。

    Args: sessions, job_id, spec。
    """
    async with sessions.session() as session:
        job = await spec.get_job(session, job_id)
        if job is None:
            return None
        job.status = BACKFILL_STATUS_SUCCEEDED
        job.error = None
        job.lease_until = None
        job.completed_at = utcnow()
        await session.flush()
        spec.on_succeeded(job)
        return job


async def _fail_job[
    ActiveT,
    EpisodeT: BackfillEpisode,
    ResolvedT,
    PredictionT: BackfillPrediction,
    JobT: BackfillJob,
](
    sessions: Sessions,
    job_id: uuid.UUID,
    error: Exception,
    spec: BackfillRunSpec[ActiveT, EpisodeT, ResolvedT, PredictionT, JobT],
) -> JobT | None:
    """将补全任务标记为失败、记录截断错误原因并触发失败日志回调。

    Args: sessions, job_id, error, spec。
    """
    reason = (str(error).strip() or type(error).__name__)[:MAX_ERROR]
    async with sessions.session() as session:
        job = await spec.get_job(session, job_id)
        if job is None:
            return None
        job.status = BACKFILL_STATUS_FAILED
        job.error = reason
        job.lease_until = None
        job.completed_at = utcnow()
        await session.flush()
        spec.on_failed(job, reason)
        return job


class BasePredictionBackfillWorker[JobT: BackfillJob](ABC):
    """周期认领并执行房间历史预测补全任务的通用 worker 基类。"""

    def __init__(self, *, sessions: Sessions) -> None:
        """初始化补全任务 worker 基础状态。Args: sessions。"""
        self._sessions = sessions
        self._stop = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """停止认领新的历史预测补全任务。"""
        self._stop.set()

    async def drain(self, timeout_s: float) -> None:
        """等待在途补全任务退出或宽限期超时。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            self._on_drain_timeout()

    async def run(self) -> None:
        """启动补基线并周期认领队列中的历史预测补全任务。"""
        await self._seed_histories()
        while not self._stop.is_set():
            has_work = await self._tick()
            if has_work or self._stop.is_set():
                continue
            try:
                async with asyncio.timeout(POLL_SECONDS):
                    await self._stop.wait()
            except TimeoutError:
                continue

    async def _seed_histories(self) -> None:
        """启动时为存量配置房间幂等补记模型时间线基线。"""
        token = bind_log_context(trace_id=new_trace_id())
        try:
            seeded = await self._seed()
            if seeded:
                self._on_seeded(seeded)
        except Exception as error:
            self._on_seed_failed(error)
        finally:
            reset_log_context(token)

    async def _tick(self) -> bool:
        """尝试认领并执行一条待处理的补全任务。"""
        self._idle.clear()
        try:
            async with self._sessions.session() as session:
                job = await self._claim_next(
                    session, now=utcnow(), lease_seconds=LEASE_SECONDS
                )
            if job is None:
                return False
            trace = parse_traceparent(job.traceparent) or new_trace_id()
            token = bind_log_context(trace_id=trace)
            try:
                await self._run_job(job.id)
            finally:
                reset_log_context(token)
            return True
        except Exception as error:
            self._on_tick_failed(error)
            return False
        finally:
            self._idle.set()

    @abstractmethod
    async def _seed(self) -> int:
        """为缺少时间线的存量配置房间补记基线并返回新增数。"""

    @abstractmethod
    async def _claim_next(
        self, session: AsyncSession, *, now: datetime, lease_seconds: int
    ) -> JobT | None:
        """认领下一条可执行的历史预测补全任务。

        Args: session, now, lease_seconds。
        """

    @abstractmethod
    async def _run_job(self, job_id: uuid.UUID) -> None:
        """执行指定标识的历史预测补全任务。Args: job_id。"""

    @abstractmethod
    def _on_drain_timeout(self) -> None:
        """记录排空宽限期超时告警。"""

    @abstractmethod
    def _on_seeded(self, room_count: int) -> None:
        """记录基线补记完成日志。Args: room_count。"""

    @abstractmethod
    def _on_seed_failed(self, error: Exception) -> None:
        """记录基线补记失败告警。Args: error。"""

    @abstractmethod
    def _on_tick_failed(self, error: Exception) -> None:
        """记录单拍轮询异常告警。Args: error。"""

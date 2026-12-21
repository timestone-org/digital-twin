"""历史开机事件的异步预测补全服务与 worker 消费循环。

不在 Alembic 迁移中回填数据：由 API 入队或运维脚本触发，worker 按块读取 EMS
开机前实测并用当前生效开机模型推理，分块提交、可恢复且绝不覆盖 recorded 记录。
"""

import asyncio
import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import commit_before_receipt
from lib.logging import (
    bind_log_context,
    current_traceparent,
    get_logger,
    new_trace_id,
    parse_traceparent,
    reset_log_context,
)
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import (
    PredictionKey,
    ac_startup_backfill_crud,
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_prediction_crud,
    room_crud,
)
from platform_server.apps.hvac.errors import (
    ModelBatchMissing,
    ModelNotReady,
    RoomNotFound,
    StartupPredictionBackfillInProgress,
)
from platform_server.apps.hvac.models import (
    AcStartupEpisode,
    AcStartupPrediction,
    AcStartupPredictionBackfill,
)
from platform_server.apps.hvac.services.ac_room_model_timeline import (
    ActiveStartupModel,
    resolve_active_startup_model,
    seed_missing_room_histories,
    sync_room_model_history,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_prediction_recorder import (
    ResolvedPrediction,
    episode_key,
    score_with_active_versions,
    to_prediction_row,
)
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_FAILED,
    BACKFILL_STATUS_QUEUED,
    BACKFILL_STATUS_SUCCEEDED,
    PREDICTION_SOURCE_RECORDED,
)

_logger = get_logger("platform.hvac.startup_backfill")

_CHUNK_SIZE = 32
_LEASE_SECONDS = 180
_POLL_SECONDS = 3.0
_MAX_ERROR = 500


@dataclass(frozen=True)
class _PreparedBackfill:
    room_id: uuid.UUID
    active: ActiveStartupModel
    candidates: tuple[AcStartupEpisode, ...]
    skipped: int


async def enqueue_backfill(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    should_recompute_backfilled: bool,
    requested_by: str,
    timezone: str,
) -> AcStartupPredictionBackfill:
    """校验房间当前批次与生效模型后，登记一条历史预测补全任务。

    Args: session, room_id, should_recompute_backfilled, requested_by,
        timezone。
    """
    if await room_crud.get(session, room_id) is None:
        raise RoomNotFound("房间不存在")
    await room_crud.lock_configuration(session, frozenset({room_id}))
    if await ac_startup_backfill_crud.find_active(session, room_id) is not None:
        raise StartupPredictionBackfillInProgress(
            "该房间已有历史预测补全任务正在执行，请稍候"
        )
    batch = await ac_startup_batch_crud.find_current(session, room_id)
    if batch is None:
        raise ModelBatchMissing("该房间还没有开机事件当前批次，请先抽取事件")
    active = await resolve_active_startup_model(session, room_id, timezone)
    if active is None:
        raise ModelNotReady(
            "该房间尚未绑定可用的开机预测工作流版本，无法补全历史预测"
        )
    await sync_room_model_history(
        session, room_id, actor=requested_by, timezone=timezone
    )
    job = AcStartupPredictionBackfill(
        room_id=room_id,
        batch_id=batch.id,
        status=BACKFILL_STATUS_QUEUED,
        should_recompute_backfilled=should_recompute_backfilled,
        requested_by=requested_by,
        traceparent=current_traceparent(),
    )
    session.add(job)
    await session.flush()
    await commit_before_receipt(session)
    _logger.info(
        "ac_startup_backfill_enqueued",
        "历史预测补全任务已入队",
        room_id=str(room_id),
        job_id=str(job.id),
        should_recompute_backfilled=should_recompute_backfilled,
    )
    return job


async def run_backfill_job(
    sessions: Sessions,
    reader: AcSourceReader,
    inference: WorkflowInference,
    job_id: uuid.UUID,
) -> AcStartupPredictionBackfill | None:
    """按块执行一条历史预测补全任务，分块提交并持续更新进度与租约。

    Args: sessions, reader, inference, job_id。
    """
    try:
        prepared = await _prepare_job(sessions, reader.timezone, job_id)
        if prepared is None:
            return None
        await _execute_chunks(sessions, reader, inference, job_id, prepared)
        return await _finish_job(sessions, job_id)
    except Exception as error:
        return await _fail_job(sessions, job_id, error)


async def _prepare_job(
    sessions: Sessions, timezone: str, job_id: uuid.UUID
) -> _PreparedBackfill | None:
    async with sessions.session() as session:
        job = await ac_startup_backfill_crud.get(session, job_id)
        if job is None:
            return None
        active = await resolve_active_startup_model(
            session, job.room_id, timezone
        )
        if active is None:
            raise ModelNotReady("该房间当前没有可用的开机预测工作流版本")
        rows = await ac_startup_episode_crud.list_by_batch(
            session, job.batch_id
        )
        candidates, skipped = _partition_episodes(
            rows, should_recompute_backfilled=job.should_recompute_backfilled
        )
        job.total_count = len(candidates)
        job.processed_count = 0
        job.predicted_count = 0
        job.unavailable_count = 0
        job.skipped_count = skipped
        job.lease_until = utcnow() + timedelta(seconds=_LEASE_SECONDS)
        await session.flush()
        return _PreparedBackfill(
            room_id=job.room_id,
            active=active,
            candidates=tuple(candidates),
            skipped=skipped,
        )


def _partition_episodes(
    rows: list[AcStartupEpisode], *, should_recompute_backfilled: bool
) -> tuple[list[AcStartupEpisode], int]:
    """区分待补全行与跳过行；recorded 记录永远跳过。"""
    candidates: list[AcStartupEpisode] = []
    skipped = 0
    for row in rows:
        if row.prediction_source == PREDICTION_SOURCE_RECORDED or (
            row.predicted_duration_minutes is not None
            and not should_recompute_backfilled
        ):
            skipped += 1
        else:
            candidates.append(row)
    return candidates, skipped


async def _execute_chunks(
    sessions: Sessions,
    reader: AcSourceReader,
    inference: WorkflowInference,
    job_id: uuid.UUID,
    prepared: _PreparedBackfill,
) -> None:
    for start in range(0, len(prepared.candidates), _CHUNK_SIZE):
        chunk = prepared.candidates[start : start + _CHUNK_SIZE]
        scored = await score_with_active_versions(
            reader=reader,
            inference=inference,
            active=prepared.active,
            episodes=chunk,
        )
        await _persist_chunk(sessions, job_id, prepared.room_id, chunk, scored)


async def _persist_chunk(
    sessions: Sessions,
    job_id: uuid.UUID,
    room_id: uuid.UUID,
    chunk: tuple[AcStartupEpisode, ...],
    scored: dict[PredictionKey, ResolvedPrediction],
) -> None:
    predicted = 0
    unavailable = 0
    skipped = 0
    durable: list[AcStartupPrediction] = []
    async with sessions.session() as session:
        for episode in chunk:
            key = episode_key(episode)
            resolved = scored.get(key)
            if resolved is None:
                unavailable += 1
                continue
            row = to_prediction_row(room_id, key, resolved)
            updated = await ac_startup_backfill_crud.update_episode_prediction(
                session, episode.id, row
            )
            if updated:
                predicted += 1
                durable.append(row)
            else:
                skipped += 1
        if durable:
            await ac_startup_prediction_crud.upsert_many(session, durable)
        job = await ac_startup_backfill_crud.get(session, job_id)
        if job is not None:
            job.processed_count += len(chunk)
            job.predicted_count += predicted
            job.unavailable_count += unavailable
            job.skipped_count += skipped
            job.lease_until = utcnow() + timedelta(seconds=_LEASE_SECONDS)
            await session.flush()


async def _finish_job(
    sessions: Sessions, job_id: uuid.UUID
) -> AcStartupPredictionBackfill | None:
    async with sessions.session() as session:
        job = await ac_startup_backfill_crud.get(session, job_id)
        if job is None:
            return None
        job.status = BACKFILL_STATUS_SUCCEEDED
        job.error = None
        job.lease_until = None
        job.completed_at = utcnow()
        await session.flush()
        _logger.info(
            "ac_startup_backfill_succeeded",
            "历史预测补全完成",
            room_id=str(job.room_id),
            job_id=str(job.id),
            predicted=job.predicted_count,
            unavailable=job.unavailable_count,
            skipped=job.skipped_count,
        )
        return job


async def _fail_job(
    sessions: Sessions, job_id: uuid.UUID, error: Exception
) -> AcStartupPredictionBackfill | None:
    reason = (str(error).strip() or type(error).__name__)[:_MAX_ERROR]
    async with sessions.session() as session:
        job = await ac_startup_backfill_crud.get(session, job_id)
        if job is None:
            return None
        job.status = BACKFILL_STATUS_FAILED
        job.error = reason
        job.lease_until = None
        job.completed_at = utcnow()
        await session.flush()
        _logger.error(
            "ac_startup_backfill_failed",
            "历史预测补全失败",
            room_id=str(job.room_id),
            job_id=str(job.id),
            reason=reason,
        )
        return job


class AcPredictionBackfillWorker:
    """周期认领并执行房间历史开机预测补全任务；启动时补记存量房间时间线基线。"""

    def __init__(
        self,
        *,
        sessions: Sessions,
        reader: AcSourceReader,
        inference: WorkflowInference,
    ) -> None:
        self._sessions = sessions
        self._reader = reader
        self._inference = inference
        self._stop = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """停止认领新的历史预测补全任务。"""
        self._stop.set()

    async def drain(self, timeout_s: float) -> None:
        """等待手上正在执行的补全任务退出。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "ac_startup_backfill_drain_timeout",
                "历史预测补全未能在宽限期内结束，租约到期后将由其他副本接力",
            )

    async def run(self) -> None:
        """启动补基线并周期认领队列中的历史预测补全任务。"""
        await self._seed_histories()
        while not self._stop.is_set():
            did_work = await self._tick()
            if did_work or self._stop.is_set():
                continue
            try:
                async with asyncio.timeout(_POLL_SECONDS):
                    await self._stop.wait()
            except TimeoutError:
                continue

    async def _seed_histories(self) -> None:
        token = bind_log_context(trace_id=new_trace_id())
        try:
            seeded = await seed_missing_room_histories(
                self._sessions, self._reader.timezone
            )
            if seeded:
                _logger.info(
                    "ac_room_model_history_seeded",
                    "已为存量配置房间补记生效模型基线",
                    room_count=seeded,
                )
        except Exception as error:
            _logger.warning(
                "ac_room_model_history_seed_failed",
                "启动补记房间模型时间线基线失败，将在后续变更或补全时自动补齐",
                error_type=type(error).__name__,
            )
        finally:
            reset_log_context(token)

    async def _tick(self) -> bool:
        self._idle.clear()
        try:
            async with self._sessions.session() as session:
                job = await ac_startup_backfill_crud.claim_next(
                    session, now=utcnow(), lease_seconds=_LEASE_SECONDS
                )
            if job is None:
                return False
            trace = parse_traceparent(job.traceparent) or new_trace_id()
            token = bind_log_context(trace_id=trace)
            try:
                await run_backfill_job(
                    self._sessions, self._reader, self._inference, job.id
                )
            finally:
                reset_log_context(token)
            return True
        except Exception as error:
            _logger.warning(
                "ac_startup_backfill_tick_failed",
                "历史预测补全轮询出错，下一拍继续",
                error_type=type(error).__name__,
            )
            return False
        finally:
            self._idle.set()

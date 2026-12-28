"""历史关机事件的异步预测补全服务与 worker 消费循环。"""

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
    ac_shutdown_backfill_crud,
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
    ac_shutdown_prediction_crud,
    room_crud,
)
from platform_server.apps.hvac.errors import (
    ModelBatchMissing,
    ModelNotReady,
    ShutdownPredictionBackfillInProgress,
)
from platform_server.apps.hvac.models import (
    AcShutdownBatch,
    AcShutdownEpisode,
    AcShutdownPrediction,
    AcShutdownPredictionBackfill,
)
from platform_server.apps.hvac.services.ac_room_shutdown_model_timeline import (
    ActiveShutdownModel,
    resolve_active_shutdown_model,
    seed_missing_shutdown_room_histories,
    sync_room_shutdown_model_history,
)
from platform_server.apps.hvac.services.ac_shutdown_prediction_recorder import (
    ResolvedShutdownPrediction,
    score_shutdown_with_active_versions,
    shutdown_episode_key,
    to_shutdown_prediction_row,
)
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_FAILED,
    BACKFILL_STATUS_QUEUED,
    BACKFILL_STATUS_SUCCEEDED,
    PREDICTION_SOURCE_RECORDED,
)

_logger = get_logger("platform.hvac.shutdown_backfill")

_CHUNK_SIZE = 32
_LEASE_SECONDS = 180
_POLL_SECONDS = 3.0
_MAX_ERROR = 500


@dataclass(frozen=True)
class _PreparedBackfill:
    room_id: uuid.UUID
    active: ActiveShutdownModel
    candidates: tuple[AcShutdownEpisode, ...]
    skipped: int


async def enqueue_shutdown_backfill(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    should_recompute_backfilled: bool,
    requested_by: str,
    timezone: str,
) -> AcShutdownPredictionBackfill:
    """校验房间关机批次与生效关机模型后，登记一条历史关机预测补全任务。

    Args: session, room_id, should_recompute_backfilled, requested_by,
        timezone。
    """
    batch = await _validate_backfill_prerequisites(
        session, room_id, requested_by, timezone
    )
    job = AcShutdownPredictionBackfill(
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
        "ac_shutdown_backfill_enqueued",
        "历史关机预测补全任务已入队",
        room_id=str(room_id),
        job_id=str(job.id),
        should_recompute_backfilled=should_recompute_backfilled,
    )
    return job


async def _validate_backfill_prerequisites(
    session: AsyncSession, room_id: uuid.UUID, actor: str, timezone: str
) -> AcShutdownBatch:
    """校验房间关机批次与生效模型并同步时间线。

    Args: session, room_id, actor, timezone。
    """
    await room_crud.require_and_lock(session, room_id)
    if (
        await ac_shutdown_backfill_crud.find_active(session, room_id)
        is not None
    ):
        raise ShutdownPredictionBackfillInProgress(
            "该房间已有历史关机预测补全任务正在执行，请稍候"
        )
    batch = await ac_shutdown_batch_crud.find_current(session, room_id)
    if batch is None:
        raise ModelBatchMissing("该房间还没有关机事件当前批次，请先抽取事件")
    active = await resolve_active_shutdown_model(session, room_id, timezone)
    if active is None:
        raise ModelNotReady(
            "该房间尚未绑定可用的关机失标工作流版本，无法补全历史预测"
        )
    await sync_room_shutdown_model_history(
        session,
        room_id,
        actor=actor,
        timezone=timezone,
        resolved=active,
    )
    return batch


async def run_shutdown_backfill_job(
    sessions: Sessions,
    timezone: str,
    inference: WorkflowInference,
    job_id: uuid.UUID,
) -> AcShutdownPredictionBackfill | None:
    """按块执行一条历史关机预测补全任务，绝不覆盖 recorded 记录。

    Args: sessions, timezone, inference, job_id。
    """
    try:
        prepared = await _prepare_job(sessions, timezone, job_id)
        if prepared is None:
            return None
        await _execute_chunks(sessions, inference, job_id, prepared)
        return await _finish_job(sessions, job_id)
    except Exception as error:
        return await _fail_job(sessions, job_id, error)


async def _prepare_job(
    sessions: Sessions, timezone: str, job_id: uuid.UUID
) -> _PreparedBackfill | None:
    async with sessions.session() as session:
        job = await ac_shutdown_backfill_crud.get(session, job_id)
        if job is None:
            return None
        active = await resolve_active_shutdown_model(
            session, job.room_id, timezone
        )
        if active is None:
            raise ModelNotReady("该房间当前没有可用的关机失标工作流版本")
        rows = await ac_shutdown_episode_crud.list_by_batch(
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
    rows: list[AcShutdownEpisode], *, should_recompute_backfilled: bool
) -> tuple[list[AcShutdownEpisode], int]:
    candidates: list[AcShutdownEpisode] = []
    skipped = 0
    for row in rows:
        if row.prediction_source == PREDICTION_SOURCE_RECORDED or (
            row.predicted_loss_minutes is not None
            and not should_recompute_backfilled
        ):
            skipped += 1
        else:
            candidates.append(row)
    return candidates, skipped


async def _execute_chunks(
    sessions: Sessions,
    inference: WorkflowInference,
    job_id: uuid.UUID,
    prepared: _PreparedBackfill,
) -> None:
    for start in range(0, len(prepared.candidates), _CHUNK_SIZE):
        chunk = prepared.candidates[start : start + _CHUNK_SIZE]
        scored = await score_shutdown_with_active_versions(
            inference=inference, active=prepared.active, episodes=chunk
        )
        await _persist_chunk(sessions, job_id, prepared.room_id, chunk, scored)


async def _persist_chunk(
    sessions: Sessions,
    job_id: uuid.UUID,
    room_id: uuid.UUID,
    chunk: tuple[AcShutdownEpisode, ...],
    scored: dict[PredictionKey, ResolvedShutdownPrediction],
) -> None:
    predicted = 0
    unavailable = 0
    skipped = 0
    durable: list[AcShutdownPrediction] = []
    async with sessions.session() as session:
        for episode in chunk:
            key = shutdown_episode_key(episode)
            resolved = scored.get(key)
            if resolved is None:
                unavailable += 1
                continue
            row = to_shutdown_prediction_row(room_id, key, resolved)
            updated = await ac_shutdown_backfill_crud.update_episode_prediction(
                session, episode.id, row
            )
            if updated:
                predicted += 1
                durable.append(row)
            else:
                skipped += 1
        if durable:
            await ac_shutdown_prediction_crud.upsert_many(session, durable)
        job = await ac_shutdown_backfill_crud.get(session, job_id)
        if job is not None:
            job.processed_count += len(chunk)
            job.predicted_count += predicted
            job.unavailable_count += unavailable
            job.skipped_count += skipped
            job.lease_until = utcnow() + timedelta(seconds=_LEASE_SECONDS)
            await session.flush()


async def _finish_job(
    sessions: Sessions, job_id: uuid.UUID
) -> AcShutdownPredictionBackfill | None:
    async with sessions.session() as session:
        job = await ac_shutdown_backfill_crud.get(session, job_id)
        if job is None:
            return None
        job.status = BACKFILL_STATUS_SUCCEEDED
        job.error = None
        job.lease_until = None
        job.completed_at = utcnow()
        await session.flush()
        _logger.info(
            "ac_shutdown_backfill_succeeded",
            "历史关机预测补全完成",
            room_id=str(job.room_id),
            job_id=str(job.id),
            predicted=job.predicted_count,
            unavailable=job.unavailable_count,
            skipped=job.skipped_count,
        )
        return job


async def _fail_job(
    sessions: Sessions, job_id: uuid.UUID, error: Exception
) -> AcShutdownPredictionBackfill | None:
    reason = (str(error).strip() or type(error).__name__)[:_MAX_ERROR]
    async with sessions.session() as session:
        job = await ac_shutdown_backfill_crud.get(session, job_id)
        if job is None:
            return None
        job.status = BACKFILL_STATUS_FAILED
        job.error = reason
        job.lease_until = None
        job.completed_at = utcnow()
        await session.flush()
        _logger.error(
            "ac_shutdown_backfill_failed",
            "历史关机预测补全失败",
            room_id=str(job.room_id),
            job_id=str(job.id),
            reason=reason,
        )
        return job


class AcShutdownPredictionBackfillWorker:
    """周期认领并执行房间历史关机预测补全任务；启动补记关机模型时间线基线。"""

    def __init__(
        self,
        *,
        sessions: Sessions,
        timezone: str,
        inference: WorkflowInference,
    ) -> None:
        self._sessions = sessions
        self._timezone = timezone
        self._inference = inference
        self._stop = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()

    def stop(self) -> None:
        """停止认领新的历史关机预测补全任务。"""
        self._stop.set()

    async def drain(self, timeout_s: float) -> None:
        """等待在途关机补全任务退出。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                await self._idle.wait()
        except TimeoutError:
            _logger.warning(
                "ac_shutdown_backfill_drain_timeout",
                "历史关机预测补全未能在宽限期内结束，租约到期后由其他副本接力",
            )

    async def run(self) -> None:
        """启动补基线并周期认领队列中的历史关机预测补全任务。"""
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
            seeded = await seed_missing_shutdown_room_histories(
                self._sessions, self._timezone
            )
            if seeded:
                _logger.info(
                    "ac_room_shutdown_model_history_seeded",
                    "已为存量关机配置房间补记生效模型基线",
                    room_count=seeded,
                )
        except Exception as error:
            _logger.warning(
                "ac_room_shutdown_model_history_seed_failed",
                "启动补记关机模型时间线基线失败，将在后续变更或补全时补齐",
                error_type=type(error).__name__,
            )
        finally:
            reset_log_context(token)

    async def _tick(self) -> bool:
        self._idle.clear()
        try:
            async with self._sessions.session() as session:
                job = await ac_shutdown_backfill_crud.claim_next(
                    session, now=utcnow(), lease_seconds=_LEASE_SECONDS
                )
            if job is None:
                return False
            trace = parse_traceparent(job.traceparent) or new_trace_id()
            token = bind_log_context(trace_id=trace)
            try:
                await run_shutdown_backfill_job(
                    self._sessions, self._timezone, self._inference, job.id
                )
            finally:
                reset_log_context(token)
            return True
        except Exception as error:
            _logger.warning(
                "ac_shutdown_backfill_tick_failed",
                "历史关机预测补全轮询出错，下一拍继续",
                error_type=type(error).__name__,
            )
            return False
        finally:
            self._idle.set()

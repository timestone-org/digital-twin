"""历史关机事件的异步预测补全服务与 worker 消费循环。"""

import uuid
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import commit_before_receipt
from lib.logging import get_logger
from platform_server.apps.hvac.crud import (
    PredictionKey,
    ac_shutdown_backfill_crud,
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
    ac_shutdown_prediction_crud,
)
from platform_server.apps.hvac.errors import (
    ShutdownPredictionBackfillInProgress,
)
from platform_server.apps.hvac.models import (
    AcShutdownEpisode,
    AcShutdownPrediction,
    AcShutdownPredictionBackfill,
)
from platform_server.apps.hvac.services._prediction_backfill_base import (
    BackfillEnqueueRequest,
    BackfillEnqueueSpec,
    BackfillRunSpec,
    BasePredictionBackfillWorker,
    enqueue_backfill_job,
    execute_backfill_job,
    partition_backfill_episodes,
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

_logger = get_logger("platform.hvac.shutdown_backfill")


def _partition_episodes(
    rows: list[AcShutdownEpisode], *, should_recompute_backfilled: bool
) -> tuple[list[AcShutdownEpisode], int]:
    """区分待补全关机事件与跳过事件，recorded 记录始终跳过。

    Args: rows, should_recompute_backfilled。
    """
    return partition_backfill_episodes(
        rows,
        should_recompute_backfilled=should_recompute_backfilled,
        has_prediction=lambda row: row.predicted_loss_minutes is not None,
    )


def _build_shutdown_job(
    *,
    room_id: uuid.UUID,
    batch_id: uuid.UUID,
    status: str,
    should_recompute_backfilled: bool,
    requested_by: str,
    traceparent: str | None,
) -> AcShutdownPredictionBackfill:
    """构造关机历史预测补全任务实体。

    Args: room_id, batch_id, status, should_recompute_backfilled,
        requested_by, traceparent。
    """
    return AcShutdownPredictionBackfill(
        room_id=room_id,
        batch_id=batch_id,
        status=status,
        should_recompute_backfilled=should_recompute_backfilled,
        requested_by=requested_by,
        traceparent=traceparent,
    )


def _log_enqueued(
    room_id: uuid.UUID,
    job_id: uuid.UUID,
    *,
    should_recompute_backfilled: bool,
) -> None:
    """记录关机历史预测补全入队日志。

    Args: room_id, job_id, should_recompute_backfilled。
    """
    _logger.info(
        "ac_shutdown_backfill_enqueued",
        "历史关机预测补全任务已入队",
        room_id=str(room_id),
        job_id=str(job_id),
        should_recompute_backfilled=should_recompute_backfilled,
    )


def _log_succeeded(job: AcShutdownPredictionBackfill) -> None:
    """记录关机历史预测补全成功日志。Args: job。"""
    _logger.info(
        "ac_shutdown_backfill_succeeded",
        "历史关机预测补全完成",
        room_id=str(job.room_id),
        job_id=str(job.id),
        predicted=job.predicted_count,
        unavailable=job.unavailable_count,
        skipped=job.skipped_count,
    )


def _log_failed(job: AcShutdownPredictionBackfill, reason: str) -> None:
    """记录关机历史预测补全失败日志。Args: job, reason。"""
    _logger.error(
        "ac_shutdown_backfill_failed",
        "历史关机预测补全失败",
        room_id=str(job.room_id),
        job_id=str(job.id),
        reason=reason,
    )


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
    spec = BackfillEnqueueSpec(
        find_active=ac_shutdown_backfill_crud.find_active,
        find_current_batch=ac_shutdown_batch_crud.find_current,
        resolve_active=resolve_active_shutdown_model,
        sync_history=sync_room_shutdown_model_history,
        build_job=_build_shutdown_job,
        commit=commit_before_receipt,
        on_enqueued=_log_enqueued,
        in_progress_error=ShutdownPredictionBackfillInProgress,
        in_progress_message="该房间已有历史关机预测补全任务正在执行，请稍候",
        batch_missing_message="该房间还没有关机事件当前批次，请先抽取事件",
        model_not_ready_message=(
            "该房间尚未绑定可用的关机失标工作流版本，无法补全历史预测"
        ),
    )
    return await enqueue_backfill_job(
        session,
        BackfillEnqueueRequest(
            room_id=room_id,
            should_recompute_backfilled=should_recompute_backfilled,
            requested_by=requested_by,
            timezone=timezone,
        ),
        spec,
    )


async def run_shutdown_backfill_job(
    sessions: Sessions,
    timezone: str,
    inference: WorkflowInference,
    job_id: uuid.UUID,
) -> AcShutdownPredictionBackfill | None:
    """按块执行一条历史关机预测补全任务，绝不覆盖 recorded 记录。

    Args: sessions, timezone, inference, job_id。
    """

    async def score_chunk(
        active: ActiveShutdownModel, chunk: tuple[AcShutdownEpisode, ...]
    ) -> dict[PredictionKey, ResolvedShutdownPrediction]:
        """按关机生效版本批量推理单个事件分块。Args: active, chunk。"""
        return await score_shutdown_with_active_versions(
            inference=inference, active=active, episodes=chunk
        )

    spec: BackfillRunSpec[
        ActiveShutdownModel,
        AcShutdownEpisode,
        ResolvedShutdownPrediction,
        AcShutdownPrediction,
        AcShutdownPredictionBackfill,
    ] = BackfillRunSpec(
        get_job=ac_shutdown_backfill_crud.get,
        resolve_active=resolve_active_shutdown_model,
        list_episodes=ac_shutdown_episode_crud.list_by_batch,
        partition=lambda rows, should_recompute: _partition_episodes(
            rows, should_recompute_backfilled=should_recompute
        ),
        score_chunk=score_chunk,
        episode_key=shutdown_episode_key,
        to_prediction_row=to_shutdown_prediction_row,
        update_episode_prediction=(
            ac_shutdown_backfill_crud.update_episode_prediction
        ),
        upsert_predictions=ac_shutdown_prediction_crud.upsert_many,
        on_succeeded=_log_succeeded,
        on_failed=_log_failed,
        model_not_ready_message="该房间当前没有可用的关机失标工作流版本",
    )
    return await execute_backfill_job(
        sessions, timezone=timezone, job_id=job_id, spec=spec
    )


class AcShutdownPredictionBackfillWorker(
    BasePredictionBackfillWorker[AcShutdownPredictionBackfill]
):
    """周期认领并执行房间历史关机预测补全任务；启动补记关机模型时间线基线。"""

    def __init__(
        self,
        *,
        sessions: Sessions,
        timezone: str,
        inference: WorkflowInference,
    ) -> None:
        """初始化历史关机预测补全 worker。

        Args: sessions, timezone, inference。
        """
        super().__init__(sessions=sessions)
        self._timezone = timezone
        self._inference = inference

    async def _seed(self) -> int:
        """补记缺少关机时间线的存量配置房间基线。"""
        return await seed_missing_shutdown_room_histories(
            self._sessions, self._timezone
        )

    async def _claim_next(
        self, session: AsyncSession, *, now: datetime, lease_seconds: int
    ) -> AcShutdownPredictionBackfill | None:
        """认领下一条关机历史预测补全任务。

        Args: session, now, lease_seconds。
        """
        return await ac_shutdown_backfill_crud.claim_next(
            session, now=now, lease_seconds=lease_seconds
        )

    async def _run_job(self, job_id: uuid.UUID) -> None:
        """执行认领到的关机历史预测补全任务。Args: job_id。"""
        await run_shutdown_backfill_job(
            self._sessions, self._timezone, self._inference, job_id
        )

    def _on_drain_timeout(self) -> None:
        """记录关机历史预测补全排空超时告警。"""
        _logger.warning(
            "ac_shutdown_backfill_drain_timeout",
            "历史关机预测补全未能在宽限期内结束，租约到期后由其他副本接力",
        )

    def _on_seeded(self, room_count: int) -> None:
        """记录存量关机配置房间时间线基线补记完成日志。Args: room_count。"""
        _logger.info(
            "ac_room_shutdown_model_history_seeded",
            "已为存量关机配置房间补记生效模型基线",
            room_count=room_count,
        )

    def _on_seed_failed(self, error: Exception) -> None:
        """记录关机模型时间线基线补记失败告警。Args: error。"""
        _logger.warning(
            "ac_room_shutdown_model_history_seed_failed",
            "启动补记关机模型时间线基线失败，将在后续变更或补全时自动补齐",
            error_type=type(error).__name__,
        )

    def _on_tick_failed(self, error: Exception) -> None:
        """记录关机历史预测补全轮询异常告警。Args: error。"""
        _logger.warning(
            "ac_shutdown_backfill_tick_failed",
            "历史关机预测补全轮询出错，下一拍继续",
            error_type=type(error).__name__,
        )

"""房间历史/线上关机失标预测 vs 实际对比摘要与补全任务读侧。"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    EpisodePage,
    ac_shutdown_backfill_crud,
    ac_shutdown_batch_crud,
    ac_shutdown_episode_crud,
    room_crud,
)
from platform_server.apps.hvac.errors import RoomNotFound
from platform_server.apps.hvac.models import (
    AcShutdownEpisode,
    AcShutdownPredictionBackfill,
)
from platform_server.apps.hvac.schemas import (
    ShutdownPredictionPointOut,
    ShutdownPredictionSummaryOut,
    StartupPredictionBackfillOut,
)
from platform_server.apps.hvac.services._episode_common import (
    ComparableEpisode,
    ComparisonFilters,
    PredictionEpisode,
    SummaryParts,
    apply_non_source_filters,
    apply_source_filter,
    assemble_summary_parts,
    build_version_refs,
    empty_summary_parts,
    extract_comparable,
)
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOME_USABLE
from platform_server.apps.modeling.services.workflow_inference import (
    version_labels_by_id,
)


async def get_shutdown_prediction_summary(
    session: AsyncSession,
    *,
    room_id: uuid.UUID,
    filters: ComparisonFilters,
) -> ShutdownPredictionSummaryOut:
    """汇总房间当前关机批次可用事件的实际 vs 预测失标误差与图表点位。

    Args: session, room_id, filters。
    """
    if await room_crud.get(session, room_id) is None:
        raise RoomNotFound("房间不存在")
    latest = await ac_shutdown_backfill_crud.latest_by_room(session, room_id)
    latest_out = to_shutdown_backfill_out(latest) if latest else None
    current = await ac_shutdown_batch_crud.find_current(session, room_id)
    if current is None:
        return _to_summary(empty_summary_parts(latest_out))
    missing = await ac_shutdown_episode_crud.count_missing_predictions(
        session, current.id
    )
    all_usable = [
        _as_prediction_episode(row)
        for row in await ac_shutdown_episode_crud.list_filtered_by_batch(
            session,
            current.id,
            filters=EpisodePage(
                limit=0,
                outcome=SHUTDOWN_OUTCOME_USABLE,
                should_include_excluded=False,
            ),
        )
    ]
    base_rows = apply_non_source_filters(all_usable, filters)
    selected_rows = apply_source_filter(base_rows, filters.prediction_source)
    versions = await build_version_refs(
        extract_comparable(all_usable),
        load_labels=lambda version_ids: version_labels_by_id(
            session, version_ids
        ),
    )
    return _to_summary(
        assemble_summary_parts(
            total_episodes=len(selected_rows),
            predicted_selected=extract_comparable(selected_rows),
            predicted_base=extract_comparable(base_rows),
            missing=missing,
            versions=versions,
            latest_backfill=latest_out,
        )
    )


async def list_shutdown_backfills(
    session: AsyncSession, room_id: uuid.UUID, *, limit: int = 10
) -> list[StartupPredictionBackfillOut]:
    """按创建时间倒序列出房间最近的历史关机预测补全任务。

    Args: session, room_id, limit。
    """
    if await room_crud.get(session, room_id) is None:
        raise RoomNotFound("房间不存在")
    rows = await ac_shutdown_backfill_crud.list_by_room(
        session, room_id, limit=limit
    )
    return [to_shutdown_backfill_out(row) for row in rows]


def to_shutdown_backfill_out(
    row: AcShutdownPredictionBackfill,
) -> StartupPredictionBackfillOut:
    """关机补全任务行 → 对外模型。Args: row。"""
    return StartupPredictionBackfillOut.model_validate(row)


def _as_prediction_episode(row: AcShutdownEpisode) -> PredictionEpisode:
    """将关机事件记录转换为通用预测对比快照。Args: row。"""
    return PredictionEpisode(
        started_at=row.started_at,
        running_set=list(row.running_set),
        actual_minutes=row.loss_minutes,
        predicted_minutes=row.predicted_loss_minutes,
        prediction_source=row.prediction_source,
        predicted_model_id=row.predicted_model_id,
        predicted_model_version_id=row.predicted_model_version_id,
    )


def _to_point(row: ComparableEpisode) -> ShutdownPredictionPointOut:
    """将标准化对比样本转换为关机失标预测对比图表点位。Args: row。"""
    return ShutdownPredictionPointOut(
        started_at=row.started_at,
        running_set=row.running_set,
        actual_minutes=row.actual_minutes,
        predicted_loss_minutes=row.predicted_minutes,
        prediction_source=row.prediction_source,
        predicted_model_version_id=row.predicted_model_version_id,
    )


def _to_summary(parts: SummaryParts) -> ShutdownPredictionSummaryOut:
    """将通用预测对比统计装配为关机失标预测对比摘要响应模型。Args: parts。"""
    return ShutdownPredictionSummaryOut(
        total_episodes=parts.total_episodes,
        predicted_episodes=parts.predicted_episodes,
        missing_predictions=parts.missing_predictions,
        overall=parts.overall,
        recorded=parts.recorded,
        backfilled=parts.backfilled,
        versions=parts.versions,
        points=[_to_point(row) for row in parts.recent],
        is_points_truncated=parts.is_points_truncated,
        latest_backfill=parts.latest_backfill,
    )

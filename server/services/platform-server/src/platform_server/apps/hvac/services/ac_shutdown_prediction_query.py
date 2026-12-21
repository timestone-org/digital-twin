"""房间历史/线上关机失标预测 vs 实际对比摘要与补全任务读侧。"""

import math
import uuid
from collections import Counter
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, cast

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
    PredictionAccuracyBlockOut,
    PredictionVersionRefOut,
    ShutdownPredictionPointOut,
    ShutdownPredictionSummaryOut,
    StartupPredictionBackfillOut,
)
from platform_server.apps.hvac.services.ac_startup_prediction_query import (
    MAX_COMPARISON_POINTS,
    ComparisonFilters,
)
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOME_USABLE
from platform_server.apps.hvac.startups import (
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)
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
        return _empty_summary(latest_out)
    missing = await ac_shutdown_episode_crud.count_missing_predictions(
        session, current.id
    )
    all_usable = await ac_shutdown_episode_crud.list_filtered_by_batch(
        session,
        current.id,
        filters=EpisodePage(
            limit=0,
            outcome=SHUTDOWN_OUTCOME_USABLE,
            should_include_excluded=False,
        ),
    )
    base_rows = _apply_non_source_filters(all_usable, filters)
    selected_rows = _apply_source_filter(base_rows, filters.prediction_source)
    versions = await _version_refs(session, all_usable)
    return _assemble_summary(
        selected_rows=selected_rows,
        base_rows=base_rows,
        missing=missing,
        versions=versions,
        latest_backfill=latest_out,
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


def _apply_non_source_filters(
    rows: list[AcShutdownEpisode], filters: ComparisonFilters
) -> list[AcShutdownEpisode]:
    result: list[AcShutdownEpisode] = []
    wanted_set = (
        list(filters.running_set) if filters.running_set is not None else None
    )
    for row in rows:
        if wanted_set is not None and list(row.running_set) != wanted_set:
            continue
        if (
            filters.model_version_id is not None
            and row.predicted_model_version_id != filters.model_version_id
        ):
            continue
        if (
            filters.started_at_gte is not None
            and row.started_at < filters.started_at_gte
        ):
            continue
        if (
            filters.started_at_lt is not None
            and row.started_at >= filters.started_at_lt
        ):
            continue
        result.append(row)
    return result


def _apply_source_filter(
    rows: list[AcShutdownEpisode], source: str | None
) -> list[AcShutdownEpisode]:
    if source is None:
        return rows
    return [row for row in rows if row.prediction_source == source]


def _assemble_summary(
    *,
    selected_rows: list[AcShutdownEpisode],
    base_rows: list[AcShutdownEpisode],
    missing: int,
    versions: list[PredictionVersionRefOut],
    latest_backfill: StartupPredictionBackfillOut | None,
) -> ShutdownPredictionSummaryOut:
    predicted_selected = _comparable(selected_rows)
    predicted_base = _comparable(base_rows)
    recorded_rows = [
        row
        for row in predicted_base
        if row.prediction_source == PREDICTION_SOURCE_RECORDED
    ]
    backfilled_rows = [
        row
        for row in predicted_base
        if row.prediction_source == PREDICTION_SOURCE_BACKFILLED
    ]
    is_truncated = len(predicted_selected) > MAX_COMPARISON_POINTS
    recent = predicted_selected[-MAX_COMPARISON_POINTS:]
    return ShutdownPredictionSummaryOut(
        total_episodes=len(selected_rows),
        predicted_episodes=len(predicted_selected),
        missing_predictions=missing,
        overall=_accuracy_block(predicted_selected),
        recorded=_accuracy_block(recorded_rows),
        backfilled=_accuracy_block(backfilled_rows),
        versions=versions,
        points=[_to_point(row) for row in recent],
        is_points_truncated=is_truncated,
        latest_backfill=latest_backfill,
    )


@dataclass(frozen=True)
class _ComparableEpisode:
    started_at: datetime
    running_set: list[str]
    actual_minutes: int
    predicted_loss_minutes: float
    prediction_source: Literal["recorded", "backfilled"]
    predicted_model_id: uuid.UUID | None
    predicted_model_version_id: uuid.UUID


def _comparable(rows: list[AcShutdownEpisode]) -> list[_ComparableEpisode]:
    items: list[_ComparableEpisode] = []
    for row in rows:
        if (
            row.loss_minutes is None
            or row.predicted_loss_minutes is None
            or row.prediction_source is None
            or row.predicted_model_version_id is None
        ):
            continue
        items.append(
            _ComparableEpisode(
                started_at=row.started_at,
                running_set=list(row.running_set),
                actual_minutes=row.loss_minutes,
                predicted_loss_minutes=row.predicted_loss_minutes,
                prediction_source=cast(
                    Literal["recorded", "backfilled"], row.prediction_source
                ),
                predicted_model_id=row.predicted_model_id,
                predicted_model_version_id=row.predicted_model_version_id,
            )
        )
    return items


def _accuracy_block(
    rows: list[_ComparableEpisode],
) -> PredictionAccuracyBlockOut:
    if not rows:
        return PredictionAccuracyBlockOut(
            sample_count=0,
            mae=None,
            rmse=None,
            bias=None,
            zero_count=0,
            zero_mae=None,
            waiting_count=0,
            waiting_mae=None,
        )
    errors = [
        row.predicted_loss_minutes - float(row.actual_minutes) for row in rows
    ]
    zero_abs = [
        abs(error)
        for row, error in zip(rows, errors, strict=True)
        if row.actual_minutes == 0
    ]
    waiting_abs = [
        abs(error)
        for row, error in zip(rows, errors, strict=True)
        if row.actual_minutes > 0
    ]
    total = len(errors)
    return PredictionAccuracyBlockOut(
        sample_count=total,
        mae=sum(abs(error) for error in errors) / total,
        rmse=math.sqrt(sum(error * error for error in errors) / total),
        bias=sum(errors) / total,
        zero_count=len(zero_abs),
        zero_mae=(sum(zero_abs) / len(zero_abs)) if zero_abs else None,
        waiting_count=len(waiting_abs),
        waiting_mae=(
            (sum(waiting_abs) / len(waiting_abs)) if waiting_abs else None
        ),
    )


async def _version_refs(
    session: AsyncSession, rows: list[AcShutdownEpisode]
) -> list[PredictionVersionRefOut]:
    total_counts: Counter[uuid.UUID] = Counter()
    recorded_counts: Counter[uuid.UUID] = Counter()
    backfilled_counts: Counter[uuid.UUID] = Counter()
    model_by_version: dict[uuid.UUID, uuid.UUID | None] = {}
    for row in _comparable(rows):
        version_id = row.predicted_model_version_id
        total_counts[version_id] += 1
        if row.prediction_source == PREDICTION_SOURCE_RECORDED:
            recorded_counts[version_id] += 1
        elif row.prediction_source == PREDICTION_SOURCE_BACKFILLED:
            backfilled_counts[version_id] += 1
        if row.predicted_model_id is not None:
            model_by_version[version_id] = row.predicted_model_id
        else:
            model_by_version.setdefault(version_id, None)
    labels = await version_labels_by_id(session, list(total_counts))
    refs = [
        PredictionVersionRefOut(
            model_version_id=version_id,
            model_id=model_by_version.get(version_id),
            name=labels[version_id][0] if version_id in labels else None,
            version=labels[version_id][1] if version_id in labels else None,
            count=count,
            recorded_count=recorded_counts[version_id],
            backfilled_count=backfilled_counts[version_id],
        )
        for version_id, count in total_counts.items()
    ]
    refs.sort(
        key=lambda item: (-item.count, item.name or "", -(item.version or 0))
    )
    return refs


def _to_point(row: _ComparableEpisode) -> ShutdownPredictionPointOut:
    return ShutdownPredictionPointOut(
        started_at=row.started_at,
        running_set=row.running_set,
        actual_minutes=row.actual_minutes,
        predicted_loss_minutes=row.predicted_loss_minutes,
        prediction_source=row.prediction_source,
        predicted_model_version_id=row.predicted_model_version_id,
    )


def _empty_summary(
    latest_backfill: StartupPredictionBackfillOut | None,
) -> ShutdownPredictionSummaryOut:
    empty = _accuracy_block([])
    return ShutdownPredictionSummaryOut(
        total_episodes=0,
        predicted_episodes=0,
        missing_predictions=0,
        overall=empty,
        recorded=empty,
        backfilled=empty,
        versions=[],
        points=[],
        is_points_truncated=False,
        latest_backfill=latest_backfill,
    )

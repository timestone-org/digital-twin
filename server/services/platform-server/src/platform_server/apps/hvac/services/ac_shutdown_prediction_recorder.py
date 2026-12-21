"""关机事件预测值解析与推理：供日增量、全量重算与历史补全共用。

直接复用关机事件已采集的停前读数与五分钟趋势，零额外外库查询；推理失败仅降级
留空并记日志，绝不阻塞关机事件落库，且缺测绝不触发置零。
"""

import math
import uuid
from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import (
    PredictionKey,
    ac_shutdown_prediction_crud,
    room_shutdown_model_history_crud,
)
from platform_server.apps.hvac.modeling.features import (
    StartConditions,
    instant_compliance,
)
from platform_server.apps.hvac.models import (
    AcShutdownEpisode,
    AcShutdownPrediction,
)
from platform_server.apps.hvac.services.ac_model_timeline_snapshot import (
    TimelineSnapshot,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_room_shutdown_model_timeline import (
    SHUTDOWN_LOSS_KIND,
    ActiveShutdownModel,
    parse_shutdown_snapshot,
)
from platform_server.apps.hvac.services.ac_shutdown_conditions import (
    has_shutdown_readings,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownEpisode,
)
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)
from platform_server.apps.modeling.services.jsonshape import as_dict
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
    regressions_by_id,
)

_logger = get_logger("platform.hvac.shutdown_predictions")
_MAX_LOSS_MINUTES = 14 * 24 * 60


type ShutdownEpisodeInput = ShutdownEpisode | AcShutdownEpisode


@dataclass(frozen=True)
class ShutdownPredictionContext:
    """抽取写入阶段解析关机预测值所需的房间与推理依赖。"""

    room_id: uuid.UUID
    inference: WorkflowInference | None
    configuration: RoomConfiguration


@dataclass(frozen=True)
class ResolvedShutdownPrediction:
    """一次关机事件最终写入事件表与留存表的首次失标预测结果。"""

    predicted_loss_minutes: float
    predicted_model_id: uuid.UUID | None
    predicted_model_version_id: uuid.UUID
    prediction_source: str
    predicted_at: datetime
    is_new: bool = False


@dataclass(frozen=True)
class _ScoreTarget:
    key: PredictionKey
    episode: ShutdownEpisodeInput
    model_id: uuid.UUID | None
    version: FrozenRegression
    source: str


def shutdown_episode_key(episode: ShutdownEpisodeInput) -> PredictionKey:
    """规范化关机事件自然键 `(started_at, sorted running_set)`。"""
    return (episode.started_at, tuple(sorted(episode.running_set)))


def to_shutdown_prediction_row(
    room_id: uuid.UUID,
    key: PredictionKey,
    resolved: ResolvedShutdownPrediction,
) -> AcShutdownPrediction:
    """构造关机自然键持久留存行。Args: room_id, key, resolved。"""
    started_at, running_set = key
    return AcShutdownPrediction(
        room_id=room_id,
        started_at=started_at,
        running_set=list(running_set),
        predicted_loss_minutes=resolved.predicted_loss_minutes,
        predicted_model_id=resolved.predicted_model_id,
        predicted_model_version_id=resolved.predicted_model_version_id,
        prediction_source=resolved.prediction_source,
        predicted_at=resolved.predicted_at,
    )


async def persist_new_shutdown_predictions(
    session: AsyncSession,
    room_id: uuid.UUID,
    predictions: dict[PredictionKey, ResolvedShutdownPrediction],
) -> None:
    """把本轮新算出的关机预测写入自然键留存表。

    Args: session, room_id, predictions。
    """
    rows = [
        to_shutdown_prediction_row(room_id, key, item)
        for key, item in predictions.items()
        if item.is_new
    ]
    if rows:
        await ac_shutdown_prediction_crud.upsert_many(session, rows)


async def resolve_shutdown_for_extraction(
    sessions: Sessions,
    context: ShutdownPredictionContext,
    episodes: Sequence[ShutdownEpisodeInput],
) -> dict[PredictionKey, ResolvedShutdownPrediction]:
    """抽取/日增量写入前解析关机预测值：优先继承留存表，其次按时间线推理。

    Args: sessions, context, episodes。
    """
    if not episodes:
        return {}
    existing, pending = await _plan_from_timeline(
        sessions, context.room_id, episodes
    )
    if not pending or context.inference is None:
        return existing
    try:
        scored = await _score_targets(
            context.inference, context.configuration, pending
        )
    except Exception as error:
        _logger.warning(
            "ac_shutdown_prediction_scoring_failed",
            "关机事件预测计算失败，本批事件继续落库并保留空预测",
            room_id=str(context.room_id),
            episode_count=len(pending),
            error_type=type(error).__name__,
        )
        return existing
    return {**existing, **scored}


async def score_shutdown_with_active_versions(
    *,
    inference: WorkflowInference,
    active: ActiveShutdownModel,
    episodes: Sequence[ShutdownEpisodeInput],
) -> dict[PredictionKey, ResolvedShutdownPrediction]:
    """使用当前生效关机模型版本批量对历史关机事件执行回填推理。

    Args: inference, active, episodes。
    """
    versions = {
        scope: version
        for (kind, scope), version in active.targets.targets.items()
        if kind == SHUTDOWN_LOSS_KIND
    }
    targets: list[_ScoreTarget] = []
    for episode in episodes:
        key = shutdown_episode_key(episode)
        version = versions.get(key[1]) or versions.get(())
        if version is None:
            continue
        targets.append(
            _ScoreTarget(
                key=key,
                episode=episode,
                model_id=active.model_id,
                version=version,
                source=PREDICTION_SOURCE_BACKFILLED,
            )
        )
    if not targets:
        return {}
    return await _score_targets(
        inference, active.targets.configuration, targets
    )


async def _plan_from_timeline(
    sessions: Sessions,
    room_id: uuid.UUID,
    episodes: Sequence[ShutdownEpisodeInput],
) -> tuple[dict[PredictionKey, ResolvedShutdownPrediction], list[_ScoreTarget]]:
    moments = [episode.started_at for episode in episodes]
    async with sessions.session() as session:
        saved = await ac_shutdown_prediction_crud.map_by_room_moments(
            session, room_id, moments
        )
        history = [
            parse_shutdown_snapshot(row)
            for row in await room_shutdown_model_history_crud.list_by_room(
                session, room_id
            )
        ]
        resolved, needed = _match_saved_and_timeline(episodes, saved, history)
        version_ids = {version_id for _, _, _, version_id in needed}
        versions = (
            await regressions_by_id(session, version_ids) if version_ids else {}
        )
    targets = [
        _ScoreTarget(
            key=key,
            episode=episode,
            model_id=model_id,
            version=versions[version_id],
            source=PREDICTION_SOURCE_RECORDED,
        )
        for key, episode, model_id, version_id in needed
        if version_id in versions
    ]
    return resolved, targets


def _match_saved_and_timeline(
    episodes: Sequence[ShutdownEpisodeInput],
    saved: dict[PredictionKey, AcShutdownPrediction],
    history: Sequence[TimelineSnapshot],
) -> tuple[
    dict[PredictionKey, ResolvedShutdownPrediction],
    list[
        tuple[PredictionKey, ShutdownEpisodeInput, uuid.UUID | None, uuid.UUID]
    ],
]:
    resolved: dict[PredictionKey, ResolvedShutdownPrediction] = {}
    needed: list[
        tuple[PredictionKey, ShutdownEpisodeInput, uuid.UUID | None, uuid.UUID]
    ] = []
    stamps = [entry.effective_at for entry in history]
    for episode in episodes:
        key = shutdown_episode_key(episode)
        stored = saved.get(key)
        if stored is not None:
            resolved[key] = ResolvedShutdownPrediction(
                predicted_loss_minutes=stored.predicted_loss_minutes,
                predicted_model_id=stored.predicted_model_id,
                predicted_model_version_id=stored.predicted_model_version_id,
                prediction_source=stored.prediction_source,
                predicted_at=stored.predicted_at,
                is_new=False,
            )
            continue
        matched = _active_at(history, stamps, episode.started_at)
        if matched is None:
            continue
        version_id = matched.version_for(key[1])
        if version_id is not None:
            needed.append((key, episode, matched.model_id, version_id))
    return resolved, needed


def _active_at(
    history: Sequence[TimelineSnapshot],
    stamps: Sequence[datetime],
    at: datetime,
) -> TimelineSnapshot | None:
    index = bisect_right(stamps, at) - 1
    if index < 0:
        return None
    return history[index]


async def _score_targets(
    inference: WorkflowInference,
    configuration: RoomConfiguration,
    targets: Sequence[_ScoreTarget],
) -> dict[PredictionKey, ResolvedShutdownPrediction]:
    members = set(configuration.members)
    results: dict[PredictionKey, ResolvedShutdownPrediction] = {}
    now = utcnow()
    for item in targets:
        if not set(item.key[1]) <= members:
            continue
        value = await _score_one(inference, configuration, item)
        if value is None:
            continue
        results[item.key] = ResolvedShutdownPrediction(
            predicted_loss_minutes=value,
            predicted_model_id=item.model_id,
            predicted_model_version_id=item.version.id,
            prediction_source=item.source,
            predicted_at=now,
            is_new=True,
        )
    return results


async def _score_one(
    inference: WorkflowInference,
    configuration: RoomConfiguration,
    item: _ScoreTarget,
) -> float | None:
    episode = item.episode
    if not all(
        has_shutdown_readings(episode.readings.get(serial, {}))
        for serial in configuration.members
    ):
        return None
    trend = (
        (episode.temp_slope_5m, episode.humidity_slope_5m)
        if episode.temp_slope_5m is not None
        and episode.humidity_slope_5m is not None
        else None
    )
    conditions = StartConditions(
        started_at=episode.started_at,
        running_set=item.key[1],
        idle_minutes=None,
        readings=episode.readings,
        shutdown_trend=trend,
    )
    fact = instant_compliance(
        conditions,
        units=[bound.unit for bound in configuration.units],
        timezone=configuration.timezone,
    )
    if fact == 0:
        return 0.0
    if _needs_trend(item.version) and trend is None:
        return None
    value = await inference.estimate(item.version, configuration, conditions)
    if (
        value is None
        or not math.isfinite(value)
        or not 0 <= value <= _MAX_LOSS_MINUTES
    ):
        return None
    return value


def _needs_trend(version: FrozenRegression) -> bool:
    source = as_dict(version.serving.get("hvac_source"))
    return source.get("input_mode") == "trend_5m"

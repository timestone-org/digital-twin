"""开机事件预测值解析与推理：供日增量、全量重算与历史补全共用。

事务边界分离：先短事务读自然键留存与生效版本时间线，再在事务外批量读 EMS
开机前实测并运行冻结工作流推理，最后由调用方在写事务内落库。
"""

import math
import uuid
from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import (
    PredictionKey,
    ac_startup_prediction_crud,
    room_model_history_crud,
)
from platform_server.apps.hvac.modeling.features import StartConditions
from platform_server.apps.hvac.models import (
    AcStartupEpisode,
    AcStartupPrediction,
)
from platform_server.apps.hvac.rooms import (
    METRIC_WORKSHOP_HUMIDITY,
    METRIC_WORKSHOP_TEMP,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_room_model_timeline import (
    STARTUP_KIND,
    ActiveStartupModel,
    TimelineSnapshot,
    parse_snapshot,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import Episode
from platform_server.apps.hvac.services.ac_startup_windows import (
    WINDOW_COLUMNS,
    startup_windows,
)
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.ac_workflow_samples import (
    load_prestart_samples,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startups import (
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
    regressions_by_id,
)

_logger = get_logger("platform.hvac.startup_predictions")


type EpisodeInput = Episode | AcStartupEpisode


@dataclass(frozen=True)
class PredictionContext:
    """抽取写入阶段解析预测值所需的房间与协作对象。"""

    room_id: uuid.UUID
    reader: AcSourceReader
    inference: WorkflowInference | None
    configuration: RoomConfiguration


@dataclass(frozen=True)
class ResolvedPrediction:
    """一次开机事件最终写入事件表与留存表的预测结果。"""

    predicted_duration_minutes: float
    predicted_model_id: uuid.UUID | None
    predicted_model_version_id: uuid.UUID
    prediction_source: str
    predicted_at: datetime
    is_new: bool = False


@dataclass(frozen=True)
class _ScoreTarget:
    key: PredictionKey
    episode: EpisodeInput
    model_id: uuid.UUID | None
    version: FrozenRegression
    source: str


def episode_key(episode: EpisodeInput) -> PredictionKey:
    """规范化事件自然键 `(started_at, sorted running_set)`。Args: episode。"""
    return (episode.started_at, tuple(sorted(episode.running_set)))


def to_prediction_row(
    room_id: uuid.UUID,
    key: PredictionKey,
    resolved: ResolvedPrediction,
) -> AcStartupPrediction:
    """构造自然键持久留存行。Args: room_id, key, resolved。"""
    started_at, running_set = key
    return AcStartupPrediction(
        room_id=room_id,
        started_at=started_at,
        running_set=list(running_set),
        predicted_duration_minutes=resolved.predicted_duration_minutes,
        predicted_model_id=resolved.predicted_model_id,
        predicted_model_version_id=resolved.predicted_model_version_id,
        prediction_source=resolved.prediction_source,
        predicted_at=resolved.predicted_at,
    )


async def persist_new_predictions(
    session: AsyncSession,
    room_id: uuid.UUID,
    predictions: dict[PredictionKey, ResolvedPrediction],
) -> None:
    """把本轮新算出的预测写入自然键留存表。

    Args: session, room_id, predictions。
    """
    rows = [
        to_prediction_row(room_id, key, item)
        for key, item in predictions.items()
        if item.is_new
    ]
    if rows:
        await ac_startup_prediction_crud.upsert_many(session, rows)


async def resolve_for_extraction(
    sessions: Sessions,
    context: PredictionContext,
    episodes: Sequence[EpisodeInput],
) -> dict[PredictionKey, ResolvedPrediction]:
    """抽取/日增量写入前解析预测值：优先继承留存表，其次按时间线推理。

    ⚠ 推理或外库补读失败仅降级为 None 并记日志，绝不阻塞开机事件落库。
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
            context.reader, context.inference, context.configuration, pending
        )
    except Exception as error:
        _logger.warning(
            "ac_startup_prediction_scoring_failed",
            "开机事件预测计算失败，本批事件继续落库并保留空预测",
            room_id=str(context.room_id),
            episode_count=len(pending),
            error_type=type(error).__name__,
        )
        return existing
    return {**existing, **scored}


async def score_with_active_versions(
    *,
    reader: AcSourceReader,
    inference: WorkflowInference,
    active: ActiveStartupModel,
    episodes: Sequence[EpisodeInput],
) -> dict[PredictionKey, ResolvedPrediction]:
    """使用当前生效模型版本批量对历史事件执行回填推理。

    Args: reader, inference, active, episodes。
    """
    versions = {
        scope: version
        for (kind, scope), version in active.targets.targets.items()
        if kind == STARTUP_KIND
    }
    targets: list[_ScoreTarget] = []
    for episode in episodes:
        key = episode_key(episode)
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
        reader, inference, active.targets.configuration, targets
    )


async def _plan_from_timeline(
    sessions: Sessions,
    room_id: uuid.UUID,
    episodes: Sequence[EpisodeInput],
) -> tuple[dict[PredictionKey, ResolvedPrediction], list[_ScoreTarget]]:
    moments = [episode.started_at for episode in episodes]
    async with sessions.session() as session:
        saved = await ac_startup_prediction_crud.map_by_room_moments(
            session, room_id, moments
        )
        history = [
            parse_snapshot(row)
            for row in await room_model_history_crud.list_by_room(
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
    episodes: Sequence[EpisodeInput],
    saved: dict[PredictionKey, AcStartupPrediction],
    history: Sequence[TimelineSnapshot],
) -> tuple[
    dict[PredictionKey, ResolvedPrediction],
    list[tuple[PredictionKey, EpisodeInput, uuid.UUID | None, uuid.UUID]],
]:
    resolved: dict[PredictionKey, ResolvedPrediction] = {}
    needed: list[
        tuple[PredictionKey, EpisodeInput, uuid.UUID | None, uuid.UUID]
    ] = []
    stamps = [entry.effective_at for entry in history]
    for episode in episodes:
        key = episode_key(episode)
        stored = saved.get(key)
        if stored is not None:
            resolved[key] = ResolvedPrediction(
                predicted_duration_minutes=stored.predicted_duration_minutes,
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
    reader: AcSourceReader,
    inference: WorkflowInference,
    configuration: RoomConfiguration,
    targets: Sequence[_ScoreTarget],
) -> dict[PredictionKey, ResolvedPrediction]:
    members = set(configuration.members)
    eligible = [item for item in targets if set(item.key[1]) <= members]
    if not eligible:
        return {}
    base = [
        (
            StartConditions(
                started_at=item.episode.started_at,
                running_set=item.key[1],
                idle_minutes=item.episode.idle_minutes,
                readings={},
            ),
            item,
        )
        for item in eligible
    ]
    prestart = await load_prestart_samples(reader, configuration, base)
    windows = await _load_windows(reader, configuration, eligible)
    results: dict[PredictionKey, ResolvedPrediction] = {}
    now = utcnow()
    for conditions, item in prestart:
        if not _has_room_observation(conditions):
            continue
        enriched = (
            replace(conditions, minute_windows=windows[item.key[0]])
            if windows is not None
            else conditions
        )
        value = await inference.estimate(item.version, configuration, enriched)
        if value is None or not math.isfinite(value) or value < 0:
            continue
        results[item.key] = ResolvedPrediction(
            predicted_duration_minutes=value,
            predicted_model_id=item.model_id,
            predicted_model_version_id=item.version.id,
            prediction_source=item.source,
            predicted_at=now,
            is_new=True,
        )
    return results


async def _load_windows(
    reader: AcSourceReader,
    configuration: RoomConfiguration,
    targets: Sequence[_ScoreTarget],
) -> dict[datetime, dict[str, float]] | None:
    needs = any(
        not set(WINDOW_COLUMNS).isdisjoint(item.version.columns)
        for item in targets
    )
    if not needs:
        return None
    moments = list(dict.fromkeys(item.key[0] for item in targets))
    return await startup_windows(reader, configuration.units, moments)


def _has_room_observation(conditions: StartConditions) -> bool:
    """开机前至少有一台机组存在温湿度有效实测，避免缺测触发误预测或置零。"""
    return any(
        values.get(METRIC_WORKSHOP_TEMP) is not None
        or values.get(METRIC_WORKSHOP_HUMIDITY) is not None
        for values in conditions.readings.values()
    )

"""关机事件预测值解析与推理：供日增量、全量重算与历史补全共用。

直接复用关机事件已采集的停前读数与五分钟趋势，零额外外库查询；推理失败仅降级
留空并记日志，绝不阻塞关机事件落库，且缺测绝不触发置零。
"""

import math
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from functools import partial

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
from platform_server.apps.hvac.services._prediction_pipeline_base import (
    ScoreTarget,
    TimelinePlanSpec,
    build_active_score_targets,
    normalize_episode_key,
    persist_new_prediction_rows,
    plan_from_timeline,
    resolve_extraction_predictions,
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
from platform_server.apps.modeling.services.jsonshape import as_dict
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
    regressions_by_id,
)

_logger = get_logger("platform.hvac.shutdown_predictions")
_MAX_LOSS_MINUTES = 14 * 24 * 60  # 首次失标预测有效时长上限（14 天）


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


def shutdown_episode_key(episode: ShutdownEpisodeInput) -> PredictionKey:
    """规范化关机事件自然键 `(started_at, sorted running_set)`。

    Args: episode。
    """
    return normalize_episode_key(episode)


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


def _from_stored_shutdown_prediction(
    stored: AcShutdownPrediction,
) -> ResolvedShutdownPrediction:
    """将持久留存关机预测行转换为不可变解析结果。Args: stored。"""
    return ResolvedShutdownPrediction(
        predicted_loss_minutes=stored.predicted_loss_minutes,
        predicted_model_id=stored.predicted_model_id,
        predicted_model_version_id=stored.predicted_model_version_id,
        prediction_source=stored.prediction_source,
        predicted_at=stored.predicted_at,
        is_new=False,
    )


def _log_scoring_failed(
    room_id: uuid.UUID, episode_count: int, error: Exception
) -> None:
    """记录关机事件预测推理降级告警日志。

    Args: room_id, episode_count, error。
    """
    _logger.warning(
        "ac_shutdown_prediction_scoring_failed",
        "关机事件预测计算失败，本批事件继续落库并保留空预测",
        room_id=str(room_id),
        episode_count=episode_count,
        error_type=type(error).__name__,
    )


async def persist_new_shutdown_predictions(
    session: AsyncSession,
    room_id: uuid.UUID,
    predictions: dict[PredictionKey, ResolvedShutdownPrediction],
) -> None:
    """把本轮新算出的关机预测写入自然键留存表。

    Args: session, room_id, predictions。
    """
    await persist_new_prediction_rows(
        session,
        room_id,
        predictions,
        is_new=lambda item: item.is_new,
        to_row=to_shutdown_prediction_row,
        upsert_many=ac_shutdown_prediction_crud.upsert_many,
    )


async def resolve_shutdown_for_extraction(
    sessions: Sessions,
    context: ShutdownPredictionContext,
    episodes: Sequence[ShutdownEpisodeInput],
) -> dict[PredictionKey, ResolvedShutdownPrediction]:
    """抽取/日增量写入前解析关机预测值：优先继承留存表，其次按时间线推理。

    Args: sessions, context, episodes。
    """
    plan_spec = TimelinePlanSpec(
        map_saved=ac_shutdown_prediction_crud.map_by_room_moments,
        list_history=room_shutdown_model_history_crud.list_by_room,
        parse_row=parse_shutdown_snapshot,
        from_stored=_from_stored_shutdown_prediction,
        load_versions=regressions_by_id,
    )

    async def plan(
        items: Sequence[ShutdownEpisodeInput],
    ) -> tuple[
        dict[PredictionKey, ResolvedShutdownPrediction],
        list[ScoreTarget[ShutdownEpisodeInput]],
    ]:
        """按留存表与关机时间线规划待推理事件。Args: items。"""
        return await plan_from_timeline(
            sessions, context.room_id, items, plan_spec
        )

    inference = context.inference
    score_fn = (
        None
        if inference is None
        else partial(_score_targets, inference, context.configuration)
    )

    return await resolve_extraction_predictions(
        room_id=context.room_id,
        episodes=episodes,
        plan=plan,
        score=score_fn,
        on_scoring_failed=_log_scoring_failed,
    )


async def score_shutdown_with_active_versions(
    *,
    inference: WorkflowInference,
    active: ActiveShutdownModel,
    episodes: Sequence[ShutdownEpisodeInput],
) -> dict[PredictionKey, ResolvedShutdownPrediction]:
    """使用当前生效关机模型版本批量对历史关机事件执行回填推理。

    Args: inference, active, episodes。
    """
    targets = build_active_score_targets(
        active.model_id,
        active.targets,
        episodes,
        kind=SHUTDOWN_LOSS_KIND,
    )
    if not targets:
        return {}
    return await _score_targets(
        inference, active.targets.configuration, targets
    )


async def _score_targets(
    inference: WorkflowInference,
    configuration: RoomConfiguration,
    targets: Sequence[ScoreTarget[ShutdownEpisodeInput]],
) -> dict[PredictionKey, ResolvedShutdownPrediction]:
    """逐条校验停前工况与趋势并计算首次失标预测时长。

    Args: inference, configuration, targets。
    """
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
    item: ScoreTarget[ShutdownEpisodeInput],
) -> float | None:
    """对单条关机事件校验实测完整度、即时失标与趋势后推理。

    Args: inference, configuration, item。
    """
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
    """判断冻结回归版本是否要求停机前五分钟趋势特征。Args: version。"""
    source = as_dict(version.serving.get("hvac_source"))
    return source.get("input_mode") == "trend_5m"

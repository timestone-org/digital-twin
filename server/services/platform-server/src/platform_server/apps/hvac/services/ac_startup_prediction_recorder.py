"""开机事件预测值解析与推理：供日增量、全量重算与历史补全共用。

事务边界分离：先短事务读自然键留存与生效版本时间线，再在事务外批量读 EMS
开机前实测并运行冻结工作流推理，最后由调用方在写事务内落库。
"""

import math
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from functools import partial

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
from platform_server.apps.hvac.services.ac_room_model_timeline import (
    STARTUP_KIND,
    ActiveStartupModel,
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
from platform_server.apps.modeling.services.workflow_inference import (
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


def episode_key(episode: EpisodeInput) -> PredictionKey:
    """规范化事件自然键 `(started_at, sorted running_set)`。Args: episode。"""
    return normalize_episode_key(episode)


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


def _from_stored_prediction(stored: AcStartupPrediction) -> ResolvedPrediction:
    """将持久留存开机预测行转换为不可变解析结果。Args: stored。"""
    return ResolvedPrediction(
        predicted_duration_minutes=stored.predicted_duration_minutes,
        predicted_model_id=stored.predicted_model_id,
        predicted_model_version_id=stored.predicted_model_version_id,
        prediction_source=stored.prediction_source,
        predicted_at=stored.predicted_at,
        is_new=False,
    )


def _log_scoring_failed(
    room_id: uuid.UUID, episode_count: int, error: Exception
) -> None:
    """记录开机事件预测推理降级告警日志。

    Args: room_id, episode_count, error。
    """
    _logger.warning(
        "ac_startup_prediction_scoring_failed",
        "开机事件预测计算失败，本批事件继续落库并保留空预测",
        room_id=str(room_id),
        episode_count=episode_count,
        error_type=type(error).__name__,
    )


async def persist_new_predictions(
    session: AsyncSession,
    room_id: uuid.UUID,
    predictions: dict[PredictionKey, ResolvedPrediction],
) -> None:
    """把本轮新算出的预测写入自然键留存表。

    Args: session, room_id, predictions。
    """
    await persist_new_prediction_rows(
        session,
        room_id,
        predictions,
        is_new=lambda item: item.is_new,
        to_row=to_prediction_row,
        upsert_many=ac_startup_prediction_crud.upsert_many,
    )


async def resolve_for_extraction(
    sessions: Sessions,
    context: PredictionContext,
    episodes: Sequence[EpisodeInput],
) -> dict[PredictionKey, ResolvedPrediction]:
    """抽取/日增量写入前解析预测值：优先继承留存表，其次按时间线推理。

    ⚠ 推理或外库补读失败仅降级为 None 并记日志，绝不阻塞开机事件落库。
    Args: sessions, context, episodes。
    """
    plan_spec = TimelinePlanSpec(
        map_saved=ac_startup_prediction_crud.map_by_room_moments,
        list_history=room_model_history_crud.list_by_room,
        parse_row=parse_snapshot,
        from_stored=_from_stored_prediction,
        load_versions=regressions_by_id,
    )

    async def plan(
        items: Sequence[EpisodeInput],
    ) -> tuple[
        dict[PredictionKey, ResolvedPrediction],
        list[ScoreTarget[EpisodeInput]],
    ]:
        """按留存表与开机时间线规划待推理事件。Args: items。"""
        return await plan_from_timeline(
            sessions, context.room_id, items, plan_spec
        )

    inference = context.inference
    score_fn = (
        None
        if inference is None
        else partial(
            _score_targets, context.reader, inference, context.configuration
        )
    )

    return await resolve_extraction_predictions(
        room_id=context.room_id,
        episodes=episodes,
        plan=plan,
        score=score_fn,
        on_scoring_failed=_log_scoring_failed,
    )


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
    targets = build_active_score_targets(
        active.model_id,
        active.targets,
        episodes,
        kind=STARTUP_KIND,
    )
    if not targets:
        return {}
    return await _score_targets(
        reader, inference, active.targets.configuration, targets
    )


async def _score_targets(
    reader: AcSourceReader,
    inference: WorkflowInference,
    configuration: RoomConfiguration,
    targets: Sequence[ScoreTarget[EpisodeInput]],
) -> dict[PredictionKey, ResolvedPrediction]:
    """批量读取开机前实测与时间窗特征并执行冻结回归推理。

    Args: reader, inference, configuration, targets。
    """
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
    targets: Sequence[ScoreTarget[EpisodeInput]],
) -> dict[datetime, dict[str, float]] | None:
    """按模型列需求批量加载开机前分钟窗特征。

    Args: reader, configuration, targets。
    """
    needs = any(
        not set(WINDOW_COLUMNS).isdisjoint(item.version.columns)
        for item in targets
    )
    if not needs:
        return None
    moments = list(dict.fromkeys(item.key[0] for item in targets))
    return await startup_windows(reader, configuration.units, moments)


def _has_room_observation(conditions: StartConditions) -> bool:
    """开机前至少有一台机组存在温湿度有效实测，避免缺测触发误预测或置零。

    Args: conditions。
    """
    return any(
        values.get(METRIC_WORKSHOP_TEMP) is not None
        or values.get(METRIC_WORKSHOP_HUMIDITY) is not None
        for values in conditions.readings.values()
    )

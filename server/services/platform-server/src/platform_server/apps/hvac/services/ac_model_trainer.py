"""训练的执行面：取数、进程池拟合、落库。跑在 worker 角色里。

⚠ 拟合是 CPU 密集，必须经进程池——几秒的阻塞会卡住同一事件循环上的另一条
消费循环与心跳（docs/AC_MODEL_DESIGN.md §4）。本模块喂给进程池的与收回来
的都是纯数据。
"""

import asyncio
import uuid
from concurrent.futures import Executor
from dataclasses import asdict, dataclass
from functools import partial

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import (
    ac_model_artifact_crud,
    ac_model_crud,
    ac_model_prediction_crud,
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_exclusion_crud,
)
from platform_server.apps.hvac.model_statuses import (
    MODEL_STATUS_FAILED,
    MODEL_STATUS_READY,
    MODEL_STATUS_TRAINING,
)
from platform_server.apps.hvac.modeling.artifact import (
    ArtifactRejected,
    SealedArtifact,
)
from platform_server.apps.hvac.modeling.candidate import (
    CandidateNotComparable,
    FitResult,
    FitSettings,
    Incumbent,
    fit_candidate,
)
from platform_server.apps.hvac.modeling.curation import (
    MAX_NORMAL_DURATION_MINUTES,
)
from platform_server.apps.hvac.modeling.evaluation import (
    ModelMetrics,
    summarize,
)
from platform_server.apps.hvac.modeling.features import (
    FEATURE_VERSION,
    EpisodeSample,
    StartConditions,
    instant_compliance,
)
from platform_server.apps.hvac.modeling.training import (
    InsufficientSamples,
    TrainedModel,
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelArtifact,
    AcModelPrediction,
    AcStartupBatch,
    AcStartupEpisode,
    AcTrainingSchedule,
)
from platform_server.apps.hvac.prediction_modes import includes_startup
from platform_server.apps.hvac.rooms import RoomUnit
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    legacy_startup_assessment,
    load_configuration,
    read_batch_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import bind_training_result
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.hvac.startup_assessment import cold_start_assessment
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_USABLE,
)

_logger = get_logger("platform.hvac.ac_model_trainer")


class TrainingRejected(Exception):
    """训练没法开始（缺数据）。异常信息就是给人看的原因。"""


# 训练一次的去向，消费者据此记不同的日志 event
TRAIN_RUN_TRAINED = "trained"
TRAIN_RUN_FAILED = "failed"
TRAIN_RUN_ORPHANED = "orphaned"
TRAIN_RUN_RETAINED = "retained"
TRAIN_RUN_NOT_REQUESTED = "not_requested"


@dataclass(frozen=True)
class TrainRun:
    """一次训练消息的处理结果。"""

    outcome: str
    reason: str | None = None


@dataclass(frozen=True)
class TrainingInputs:
    """训练要用的全部数据，一次读出。"""

    samples: list[EpisodeSample]
    units: list[RoomUnit]
    batch: AcStartupBatch
    configuration: RoomConfiguration
    precomputed_batch_id: uuid.UUID | None = None


@dataclass(frozen=True)
class _TrainingJob:
    model_id: uuid.UUID
    dispatch_id: uuid.UUID | None
    room_id: uuid.UUID
    serving_sets: list[list[str]]
    half_life_days: float
    incumbent: Incumbent | None


async def run_training(
    database: Sessions,
    *,
    executor: Executor,
    timezone: str,
    model_id: uuid.UUID,
    precomputed_batch_id: uuid.UUID | None = None,
) -> TrainRun:
    """跑一次训练：标记 → 取数 → 进程池拟合 → 落库。

    幂等：重复消息按行里的当前配置再训一次，结果覆盖写，收敛到同一状态。
    ⚠ 标记 `training` 是单独一个事务：训练要跑几十秒，页面在这期间必须能
    看到「训练中」，而不是一个纹丝不动的 queued。
    Args: database, executor, timezone, model_id。
    """
    try:
        async with database.session() as session:
            job = await _begin_training(session, model_id)
        if isinstance(job, TrainRun):
            return job
        async with database.session() as session:
            inputs = await load_training_inputs(
                session,
                job.room_id,
                timezone=timezone,
                precomputed_batch_id=precomputed_batch_id,
            )
        result = await _fit(
            executor,
            inputs,
            job,
        )
    except (
        ArtifactRejected,
        CandidateNotComparable,
        InsufficientSamples,
        TrainingRejected,
    ) as error:
        return await _mark_failed(database, model_id, reason=str(error))
    if result.trained is not None:
        _log_curation(model_id, job.room_id, result.trained)
    async with database.session() as session:
        return await _persist(session, job, inputs, result)


async def _begin_training(
    session: AsyncSession, model_id: uuid.UUID
) -> _TrainingJob | TrainRun:
    model = await ac_model_crud.lock(session, model_id)
    if model is None:
        return TrainRun(TRAIN_RUN_ORPHANED, reason="模型已被删除")
    if not includes_startup(model.prediction_mode):
        return TrainRun(TRAIN_RUN_NOT_REQUESTED)
    model.status = MODEL_STATUS_TRAINING
    scheduled = await _scheduled_rule(session, model)
    incumbent = None
    if scheduled is not None and model.trained_at is not None:
        incumbent = await _read_incumbent(session, model)
    return _TrainingJob(
        model.id,
        model.training_dispatch_id,
        model.room_id,
        [list(item) for item in model.serving_sets],
        model.half_life_days,
        incumbent,
    )


async def _read_incumbent(session: AsyncSession, model: AcModel) -> Incumbent:
    stored = await ac_model_artifact_crud.get(session, model.id)
    if stored is None or model.window_end is None:
        raise TrainingRejected("现用工件缺少可核对的训练窗口，请先手动重训")
    artifact = SealedArtifact(
        stored.payload,
        stored.digest,
        stored.format_version,
        stored.sklearn_version,
    )
    return Incumbent(artifact, model.window_end)


async def _scheduled_rule(
    session: AsyncSession, model: AcModel
) -> AcTrainingSchedule | None:
    if model.training_dispatch_id is None:
        return None
    rule = await session.get(AcTrainingSchedule, model.id)
    if rule is None or rule.last_dispatch_id != model.training_dispatch_id:
        return None
    return rule


def _log_curation(
    model_id: uuid.UUID, room_id: uuid.UUID, trained: TrainedModel
) -> None:
    """记录长时长剔除和达标标签不一致的计数。

    Args: model_id, room_id, trained。
    """
    if trained.overlong_episode_count:
        _logger.info(
            "ac_model_long_durations_excluded",
            "超过正常工况达标时长上限的样本已排除",
            model_id=str(model_id),
            room_id=str(room_id),
            excluded_count=trained.overlong_episode_count,
            max_duration_minutes=MAX_NORMAL_DURATION_MINUTES,
        )
    if not trained.contradictory_count and not trained.unexplained_zero_count:
        return
    _logger.warning(
        "ac_model_stale_labels_detected",
        "开机事件的标签与当前达标范围对不上",
        model_id=str(model_id),
        room_id=str(room_id),
        dropped_count=trained.contradictory_count,
        unexplained_zero_count=trained.unexplained_zero_count,
        trained_count=trained.sample_count,
    )


async def load_training_inputs(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    timezone: str,
    precomputed_batch_id: uuid.UUID | None = None,
) -> TrainingInputs:
    """读出当前批次或明确指定批次的可用事件与房间机组。

    Args: session, room_id, timezone, precomputed_batch_id。
    """
    batch = await _training_batch(session, room_id, precomputed_batch_id)
    configuration = await load_configuration(
        session, room_id, timezone=timezone, rules=ExtractionRules()
    )
    bound = configuration.units
    if not bound:
        raise TrainingRejected("这个房间没有一台空调绑定了数据源")
    if precomputed_batch_id is None and (
        batch.configuration_snapshot is None
        or batch.params_fingerprint != configuration.fingerprint()
    ):
        raise TrainingRejected(
            "达标范围、季节或数据配置已变更，请先全量重算开机事件"
        )
    units = sorted((item.unit for item in bound), key=lambda unit: unit.serial)
    excluded = await ac_startup_exclusion_crud.map_by_room(session, room_id)
    episodes = await ac_startup_episode_crud.list_by_batch(session, batch.id)
    assessment = legacy_startup_assessment(
        batch, read_batch_configuration(batch)
    )
    samples = [
        _to_sample(row)
        for row in episodes
        if row.outcome == OUTCOME_USABLE
        and row.started_at not in excluded
        and (assessment is None or assessment.allows(row.started_at))
    ]
    if precomputed_batch_id is not None:
        samples = _screen_precomputed(samples, units, timezone)
    return TrainingInputs(
        samples=samples,
        units=units,
        batch=batch,
        configuration=configuration,
        precomputed_batch_id=precomputed_batch_id,
    )


async def _training_batch(
    session: AsyncSession, room_id: uuid.UUID, batch_id: uuid.UUID | None
) -> AcStartupBatch:
    if batch_id is not None:
        return await require_precomputed_batch(session, room_id, batch_id)
    batch = await ac_startup_batch_crud.find_current(session, room_id)
    if batch is None:
        raise TrainingRejected("这个房间还没有抽取出来的当前批次，先去重算")
    return batch


async def require_precomputed_batch(
    session: AsyncSession, room_id: uuid.UUID, batch_id: uuid.UUID
) -> AcStartupBatch:
    """校验选中的已计算批次完整并属于房间。Args: session, room_id, batch_id。"""
    batch = await ac_startup_batch_crud.get(session, batch_id)
    if (
        batch is None
        or batch.room_id != room_id
        or batch.status != BATCH_STATUS_READY
    ):
        raise TrainingRejected("选中的开机事件批次不属于此房间或尚未计算完成")
    return batch


def _screen_precomputed(
    samples: list[EpisodeSample], units: list[RoomUnit], timezone: str
) -> list[EpisodeSample]:
    serials = frozenset(unit.serial for unit in units)
    assessment = cold_start_assessment(units, timezone)
    kept: list[EpisodeSample] = []
    for sample in samples:
        conditions = sample.conditions
        if (
            not conditions.running_set
            or not set(conditions.running_set) <= serials
        ):
            continue
        if assessment.allows(conditions.started_at):
            actual = instant_compliance(
                conditions, units=units, timezone=timezone
            )
            if actual is not None and (actual == 1.0) != (
                sample.duration_minutes == 0
            ):
                continue
        kept.append(sample)
    return kept


def _to_sample(row: AcStartupEpisode) -> EpisodeSample:
    """事件行 → 训练样本。

    Args: row。
    """
    # usable 的事件由表上的 CHECK 保证有时长；这里的 0 只为类型收敛
    duration = row.duration_minutes if row.duration_minutes is not None else 0
    return EpisodeSample(
        conditions=StartConditions(
            started_at=row.started_at,
            running_set=tuple(row.running_set),
            idle_minutes=row.idle_minutes,
            readings=row.readings,
        ),
        duration_minutes=duration,
    )


async def _fit(
    executor: Executor,
    inputs: TrainingInputs,
    job: _TrainingJob,
) -> FitResult:
    """把拟合丢进进程池并等结果。

    Args: executor, inputs, job。
    """
    settings = FitSettings(
        inputs.units,
        inputs.configuration.timezone,
        job.half_life_days,
        job.serving_sets,
    )
    return await asyncio.get_running_loop().run_in_executor(
        executor,
        partial(fit_candidate, inputs.samples, settings, job.incumbent),
    )


async def _persist(
    session: AsyncSession,
    job: _TrainingJob,
    inputs: TrainingInputs,
    result: FitResult,
) -> TrainRun:
    """工件、折外预测、指标与出处在同一事务里落库。

    Args: session, job, inputs, result。
    """
    model = await ac_model_crud.lock(session, job.model_id)
    if model is None or model.training_dispatch_id != job.dispatch_id:
        # 训练期间被删了：产物无处可放，丢弃即可（级联已把从表清干净）
        return TrainRun(TRAIN_RUN_ORPHANED, reason="模型在训练期间被删除")
    rule = await _scheduled_rule(session, model)
    current = await load_configuration(
        session,
        model.room_id,
        timezone=inputs.configuration.timezone,
        rules=ExtractionRules(),
        should_lock_units=True,
    )
    if current.fingerprint() != inputs.configuration.fingerprint():
        return _set_failure(
            model, rule, "训练期间季节或数据配置已变更，请重算并重训"
        )
    if rule is not None:
        retained = _finish_scheduled(model, rule, result)
        if retained is not None:
            return retained
    return await _save_trained(session, model, inputs, result)


def _finish_scheduled(
    model: AcModel, rule: AcTrainingSchedule, result: FitResult
) -> TrainRun | None:
    report = result.comparison
    if report is not None:
        rule.sample_count = report.sample_count
        rule.incumbent_mae = report.incumbent_mae
        rule.candidate_mae = report.candidate_mae
    if result.trained is None:
        model.status = MODEL_STATUS_READY
        model.error = None
        rule.last_status = "retained"
        rule.last_reason = result.reason
        return TrainRun(TRAIN_RUN_RETAINED, reason=result.reason)
    rule.last_status = "promoted" if report is not None else "initialized"
    rule.last_reason = None
    return None


async def _save_trained(
    session: AsyncSession,
    model: AcModel,
    inputs: TrainingInputs,
    result: FitResult,
) -> TrainRun:
    trained = result.trained
    if trained is None:
        return _set_failure(model, None, "训练未生成可用工件")
    metrics = summarize(trained.oof, model.serving_sets)
    await ac_model_artifact_crud.put(
        session,
        AcModelArtifact(
            model_id=model.id,
            payload=trained.artifact.payload,
            digest=trained.artifact.digest,
            format_version=trained.artifact.format_version,
            sklearn_version=trained.artifact.sklearn_version,
        ),
    )
    await ac_model_prediction_crud.replace_all(
        session,
        model_id=model.id,
        rows=_prediction_rows(model.id, trained),
    )
    _snapshot(model, inputs, trained, metrics)
    await bind_training_result(session, model, inputs.configuration)
    return TrainRun(TRAIN_RUN_TRAINED)


def _snapshot(
    model: AcModel,
    inputs: TrainingInputs,
    trained: TrainedModel,
    metrics: ModelMetrics,
) -> None:
    """把训练出处与评估写到模型行上。

    Args: model, inputs, trained, metrics。
    """
    model.configuration_snapshot = inputs.configuration.snapshot()
    model.status = MODEL_STATUS_READY
    model.error = None
    model.trained_at = utcnow()
    model.feature_version = FEATURE_VERSION
    model.batch_fingerprint = inputs.batch.params_fingerprint
    model.precomputed_batch_id = inputs.precomputed_batch_id
    model.batch_logic_version = inputs.batch.logic_version
    model.window_start = inputs.batch.window_start
    model.window_end = inputs.batch.window_end
    model.sample_count = trained.sample_count
    model.metrics = metrics_to_json(metrics)


def metrics_to_json(metrics: ModelMetrics) -> dict[str, object]:
    """评估 → JSONB 形状；PATCH 改服务组合后就地重汇总也走它。

    Args: metrics。
    """
    return {
        "overall": asdict(metrics.overall),
        "by_set": {
            key: asdict(block) if block is not None else None
            for key, block in metrics.by_set.items()
        },
    }


async def _mark_failed(
    database: Sessions, model_id: uuid.UUID, *, reason: str
) -> TrainRun:
    """标记失败并带上人话原因。

    ⚠ 只改状态与原因，不动工件/预测/评估：重训失败保留上一份能用的产物
    （docs/AC_MODEL_DESIGN.md §3.1）。
    Args: database, model_id, reason。
    """
    async with database.session() as session:
        model = await ac_model_crud.lock(session, model_id)
        if model is None:
            return TrainRun(TRAIN_RUN_ORPHANED, reason="模型已被删除")
        if not includes_startup(model.prediction_mode):
            return TrainRun(TRAIN_RUN_NOT_REQUESTED)
        return _set_failure(
            model, await _scheduled_rule(session, model), reason
        )


def _set_failure(
    model: AcModel, rule: AcTrainingSchedule | None, reason: str
) -> TrainRun:
    if rule is not None:
        rule.last_status = "failed"
        rule.last_reason = reason
    has_serving_model = rule is not None and model.trained_at is not None
    model.status = (
        MODEL_STATUS_READY if has_serving_model else MODEL_STATUS_FAILED
    )
    model.error = None if has_serving_model else reason
    return TrainRun(TRAIN_RUN_FAILED, reason=reason)


async def mark_failed(
    database: Sessions, model_id: uuid.UUID, *, reason: str
) -> None:
    """给消费者的失败出口（超时或未知异常时调用）。

    Args: database, model_id, reason。
    """
    await _mark_failed(database, model_id, reason=reason)


def _prediction_rows(
    model_id: uuid.UUID, trained: TrainedModel
) -> list[AcModelPrediction]:
    return [
        AcModelPrediction(
            model_id=model_id,
            started_at=row.started_at,
            running_set=list(row.running_set),
            actual_minutes=row.actual_minutes,
            p10=row.p10,
            p50=row.p50,
            p90=row.p90,
            fold=row.fold,
        )
        for row in trained.oof
    ]

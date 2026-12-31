"""提供历史空调模型的训练调度、拟合与结果落库能力。"""

import asyncio
import uuid
from collections.abc import Sequence
from concurrent.futures import Executor
from dataclasses import asdict, dataclass
from functools import partial

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from integration.legacy_hvac.artifact import (
    ArtifactRejected,
    SealedArtifact,
)
from integration.legacy_hvac.candidate import (
    CandidateNotComparable,
    FitResult,
    FitSettings,
    Incumbent,
    fit_candidate,
)
from integration.legacy_hvac.training import (
    InsufficientSamples,
    TrainedModel,
)
from lib.db import CrudBase
from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import ac_model_crud
from platform_server.apps.hvac.model_statuses import (
    MODEL_STATUS_FAILED,
    MODEL_STATUS_READY,
    MODEL_STATUS_TRAINING,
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
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelArtifact,
    AcModelPrediction,
    AcTrainingSchedule,
)
from platform_server.apps.hvac.prediction_modes import includes_startup
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_training_inputs import (
    TrainingInputs,
    TrainingRejected,
    load_training_inputs,
    require_precomputed_batch,
)
from platform_server.apps.hvac.services.sessions import Sessions

__all__ = [
    "TRAIN_RUN_FAILED",
    "TRAIN_RUN_NOT_REQUESTED",
    "TRAIN_RUN_ORPHANED",
    "TRAIN_RUN_RETAINED",
    "TRAIN_RUN_TRAINED",
    "AcModelArtifactCrud",
    "TrainRun",
    "TrainingInputs",
    "TrainingRejected",
    "ac_model_artifact_crud",
    "load_training_inputs",
    "mark_failed",
    "metrics_to_json",
    "replace_model_predictions",
    "require_precomputed_batch",
    "run_training",
]

_logger = get_logger("platform.hvac.ac_model_trainer")


class AcModelArtifactCrud(CrudBase[AcModelArtifact]):
    """提供历史空调模型工件记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化模型工件数据访问对象。"""
        super().__init__(AcModelArtifact)

    async def put(
        self, session: AsyncSession, artifact: AcModelArtifact
    ) -> None:
        """覆盖保存指定模型的工件记录。

        Args: session, artifact。
        """
        found = await session.get(AcModelArtifact, artifact.model_id)
        if found is not None:
            await session.delete(found)
            await session.flush()
        session.add(artifact)
        await session.flush()


ac_model_artifact_crud = AcModelArtifactCrud()


async def replace_model_predictions(
    session: AsyncSession,
    *,
    model_id: uuid.UUID,
    rows: Sequence[AcModelPrediction],
) -> None:
    """整体替换指定模型的全部折外预测记录。

    Args: session, model_id, rows。
    """
    await session.execute(
        delete(AcModelPrediction).where(AcModelPrediction.model_id == model_id)
    )
    session.add_all(rows)
    await session.flush()


TRAIN_RUN_TRAINED = "trained"  # 训练完成
TRAIN_RUN_FAILED = "failed"  # 训练失败
TRAIN_RUN_ORPHANED = "orphaned"  # 模型已删除或已替换
TRAIN_RUN_RETAINED = "retained"  # 保留现有模型
TRAIN_RUN_NOT_REQUESTED = "not_requested"  # 未请求启动训练


@dataclass(frozen=True)
class TrainRun:
    """表示单次训练任务的执行结果。"""

    outcome: str
    reason: str | None = None


@dataclass(frozen=True)
class _TrainingJob:
    """封装单次训练任务所需的配置快照。"""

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
    """执行指定空调模型的训练与结果持久化流程。

    Args: database, executor, timezone, model_id, precomputed_batch_id。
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
    """校验模型状态并准备训练任务配置。

    Args: session, model_id。
    """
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
    """读取现用模型工件及其训练窗口信息。

    Args: session, model。
    """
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
    """获取与当前调度批次匹配的定时训练规则。

    Args: session, model。
    """
    if model.training_dispatch_id is None:
        return None
    rule = await session.get(AcTrainingSchedule, model.id)
    if rule is None or rule.last_dispatch_id != model.training_dispatch_id:
        return None
    return rule


def _log_curation(
    model_id: uuid.UUID, room_id: uuid.UUID, trained: TrainedModel
) -> None:
    """记录样本筛选与标签一致性告警日志。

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


async def _fit(
    executor: Executor,
    inputs: TrainingInputs,
    job: _TrainingJob,
) -> FitResult:
    """异步执行候选模型拟合与评估。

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
    """持久化训练产物、评估结果及调度状态。

    Args: session, job, inputs, result。
    """
    model = await ac_model_crud.lock(session, job.model_id)
    if model is None or model.training_dispatch_id != job.dispatch_id:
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
    """根据评估结果更新定时训练规则状态。

    Args: model, rule, result。
    """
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
    """保存新生成的训练结果并更新模型元数据。

    Args: session, model, inputs, result。
    """
    trained = result.trained
    if trained is None:
        return _set_failure(model, None, "训练未生成可用工件")
    await store_training_result(session, model, trained)
    _snapshot(model, inputs, trained)
    return TrainRun(TRAIN_RUN_TRAINED)


async def store_training_result(
    session: AsyncSession, model: AcModel, trained: TrainedModel
) -> None:
    """保存模型工件、折外预测记录与汇总指标。Args: session, model, trained。"""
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
    await replace_model_predictions(
        session,
        model_id=model.id,
        rows=_prediction_rows(model.id, trained),
    )
    model.metrics = metrics_to_json(metrics)


def _snapshot(
    model: AcModel,
    inputs: TrainingInputs,
    trained: TrainedModel,
) -> None:
    """将本次训练的来源与评估元信息写入模型记录。

    Args: model, inputs, trained。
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


def metrics_to_json(metrics: ModelMetrics) -> dict[str, object]:
    """将模型评估指标转换为可序列化字典。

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
    """将模型标记为失败状态并记录失败原因。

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
    """设置模型及对应定时规则的失败状态。

    Args: model, rule, reason。
    """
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
    """对外暴露的模型训练失败标记入口。

    Args: database, model_id, reason。
    """
    await _mark_failed(database, model_id, reason=reason)


def _prediction_rows(
    model_id: uuid.UUID, trained: TrainedModel
) -> list[AcModelPrediction]:
    """构建待写入的折外预测记录列表。

    Args: model_id, trained。
    """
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

"""模型管理写侧服务：提供创建、更新、删除与训练入队能力。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import commit_before_receipt
from lib.logging import get_logger
from lib.stream import StreamGroup, StreamLike
from lib.utils.ids import uuid7
from platform_server.apps.hvac.crud import (
    ac_model_crud,
    ac_model_prediction_crud,
    ac_model_set_binding_crud,
    ac_selection,
    ac_startup_batch_crud,
)
from platform_server.apps.hvac.errors import (
    ModelBatchMissing,
    ModelConfigInvalid,
    ModelNameTaken,
    ModelNotFound,
    ModelTrainingInProgress,
    PublicationNodeTaken,
    RoomNotFound,
)
from platform_server.apps.hvac.model_statuses import (
    MODEL_STATUS_FAILED,
    MODEL_STATUS_QUEUED,
    MODEL_STATUS_TRAINING,
)
from platform_server.apps.hvac.modeling.evaluation import (
    OofPrediction,
    set_key,
    summarize,
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcStartupBatch,
    AcUnit,
    Room,
    Workshop,
)
from platform_server.apps.hvac.prediction_modes import (
    PredictionMode,
    includes_startup,
    require_shutdown,
    require_startup,
)
from platform_server.apps.hvac.schemas import (
    AcModelCreateIn,
    AcModelPatchIn,
)
from platform_server.apps.hvac.services import (
    ac_dispatch,
    ac_model_queue,
    ac_room_model_timeline,
)
from platform_server.apps.hvac.services.ac_model_queue import TrainMessage
from platform_server.apps.hvac.services.ac_model_trainer import metrics_to_json
from platform_server.apps.hvac.services.ac_training_inputs import (
    TrainingRejected,
    require_precomputed_batch,
    require_precomputed_shutdown_batch,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.modeling.services.hvac_training_run import (
    is_shutdown_training,
    training_source,
)

# 同房间模型名的唯一约束，见 models/ac_model.py
_NAME_CONSTRAINT = "uq_hvac_ac_models_room_id_name"

_logger = get_logger("platform.hvac.ac_model_service")


async def list_with_refs(
    session: AsyncSession, *, room_id: uuid.UUID | None
) -> list[tuple[AcModel, Room, Workshop]]:
    """全部模型连同房间与车间（可按房间过滤），新建的在前。

    Args: session, room_id。
    """
    statement = (
        select(AcModel, Room, Workshop)
        .join(Room, AcModel.room_id == Room.id)
        .join(Workshop, Room.workshop_id == Workshop.id)
        .order_by(AcModel.created_at.desc(), AcModel.id.desc())
    )
    if room_id is not None:
        statement = statement.where(AcModel.room_id == room_id)
    rows = await session.execute(statement)
    return [(model, room, workshop) for model, room, workshop in rows.all()]


async def get_with_refs(
    session: AsyncSession, model_id: uuid.UUID
) -> tuple[AcModel, Room, Workshop]:
    """按 id 取一个模型连同房间与车间，没有就 404。

    Args: session, model_id。
    """
    rows = await session.execute(
        select(AcModel, Room, Workshop)
        .join(Room, AcModel.room_id == Room.id)
        .join(Workshop, Room.workshop_id == Workshop.id)
        .where(AcModel.id == model_id)
    )
    found = rows.first()
    if found is None:
        raise ModelNotFound("模型不存在")
    return (found[0], found[1], found[2])


async def get_model(session: AsyncSession, model_id: uuid.UUID) -> AcModel:
    """按 id 取一个模型，没有就 404。

    Args: session, model_id。
    """
    model = await ac_model_crud.get(session, model_id)
    if model is None:
        raise ModelNotFound("模型不存在")
    return model


async def require_room(session: AsyncSession, room_id: uuid.UUID) -> None:
    """校验指定房间存在。Args: session, room_id。"""
    if await session.get(Room, room_id) is None:
        raise RoomNotFound("房间不存在")


async def _validate_pipeline(
    session: AsyncSession,
    pipeline_id: uuid.UUID,
    room_id: uuid.UUID,
    mode: PredictionMode | None,
    groups: list[list[str]],
) -> bool:
    """校验训练工作流与房间、预测模式及服务组合的兼容性。

    Args: session, pipeline_id, room_id, mode, groups。
    """
    source = await training_source(session, pipeline_id, room_id)
    if is_shutdown_training(source):
        require_shutdown(mode)
        return True
    require_startup(mode)
    if source.running_set and not any(
        sorted(group) == list(source.running_set) for group in groups
    ):
        raise ModelConfigInvalid("请在服务组合中选择训练工作流的精确组合")
    return False


async def create_model(
    session: AsyncSession, payload: AcModelCreateIn, *, created_by: str
) -> tuple[AcModel, TrainMessage | None]:
    """创建房间预测配置，启用开机时同时登记首次训练。

    Args: session, payload, created_by。
    """
    await require_room(session, payload.room_id)
    if payload.training_pipeline_id is not None:
        await _validate_pipeline(
            session,
            payload.training_pipeline_id,
            payload.room_id,
            payload.prediction_mode,
            payload.serving_sets,
        )
    should_train = payload.training_pipeline_id is not None
    if (
        should_train
        and includes_startup(payload.prediction_mode)
        and await ac_startup_batch_crud.find_current(session, payload.room_id)
        is None
    ):
        raise ModelBatchMissing("这个房间还没有开机事件，请先抽取事件")
    serials = await _room_serials(session, payload.room_id)
    serving_sets = _normalized_sets(payload.serving_sets, serials)
    model = AcModel(
        room_id=payload.room_id,
        name=payload.name,
        description=_description(payload.description),
        training_pipeline_id=payload.training_pipeline_id,
        prediction_mode=payload.prediction_mode,
        serving_sets=serving_sets,
        half_life_days=payload.half_life_days,
        status=(MODEL_STATUS_QUEUED),
        created_by=created_by,
    )
    session.add(model)
    await _flush_named(session)
    message = stage_training(session, model) if should_train else None
    return model, message


async def patch_model(
    session: AsyncSession,
    model_id: uuid.UUID,
    payload: AcModelPatchIn,
    *,
    actor: str = "system",
    timezone: str | None = None,
) -> AcModel:
    """改名、改描述或改服务组合；改组合就地重汇总评估并同步房间时间线。

    Args: session, model_id, payload, actor, timezone。
    """
    model = await ac_model_crud.lock(session, model_id)
    if model is None:
        raise ModelNotFound("模型不存在")
    has_name_change = False
    if payload.name is not None and payload.name != model.name:
        model.name = payload.name
        has_name_change = True
    if "description" in payload.model_fields_set:
        model.description = _description(payload.description)
    if payload.serving_sets is not None:
        if has_name_change:
            await _flush_named(session)
        if not payload.serving_sets and includes_startup(model.prediction_mode):
            raise ModelConfigInvalid("开机预测至少需要一个服务组合")
        serials = await _room_serials(session, model.room_id)
        model.serving_sets = _normalized_sets(payload.serving_sets, serials)
        await _resummarize(session, model)
    await _flush_named(session)
    await ac_room_model_timeline.sync_all_room_model_histories(
        session, model.room_id, actor=actor, timezone=timezone
    )
    return model


def _description(text: str | None) -> str | None:
    """将纯空白描述规范化为空值。Args: text。"""
    return text if text is not None and text.strip() else None


async def _flush_named(session: AsyncSession) -> None:
    """刷新会话并将同房间重名冲突转换为领域错误。Args: session。"""
    try:
        await session.flush()
    except IntegrityError as error:
        if _NAME_CONSTRAINT not in str(error.orig):
            raise
        raise ModelNameTaken("这个房间里已经有同名模型") from error


async def _resummarize(session: AsyncSession, model: AcModel) -> None:
    """按存好的折外预测给新的服务组合重算分组评估。

    Args: session, model。
    """
    if model.metrics is None:
        return
    rows = await ac_model_prediction_crud.page(
        session,
        model_id=model.id,
        running_set=None,
        offset=0,
        limit=1_000_000,
    )
    oof = [
        OofPrediction(
            started_at=row.started_at,
            running_set=tuple(row.running_set),
            actual_minutes=row.actual_minutes,
            p10=row.p10,
            p50=row.p50,
            p90=row.p90,
            fold=row.fold,
        )
        for row in rows
    ]
    if not oof:
        return
    model.metrics = metrics_to_json(summarize(oof, model.serving_sets))


async def request_retrain(
    session: AsyncSession,
    model_id: uuid.UUID,
    *,
    training_pipeline_id: uuid.UUID | None = None,
    precomputed_batch_id: uuid.UUID | None = None,
    should_commit: bool = True,
) -> tuple[AcModel, TrainMessage]:
    """提交重训请求并登记待派发训练任务。

    Args: session, model_id, training_pipeline_id, precomputed_batch_id,
        should_commit。
    """
    model = await ac_model_crud.lock(session, model_id)
    if model is None:
        raise ModelNotFound("模型不存在")
    if model.status in (MODEL_STATUS_QUEUED, MODEL_STATUS_TRAINING):
        raise ModelTrainingInProgress(
            "这个模型已经排队或正在训练，重复触发只会白算一遍"
        )
    pipeline = training_pipeline_id or model.training_pipeline_id
    if pipeline is None:
        raise ModelConfigInvalid("请先为预测配置绑定训练工作流")
    is_shutdown = await _validate_pipeline(
        session,
        pipeline,
        model.room_id,
        model.prediction_mode,
        model.serving_sets,
    )
    model.training_pipeline_id = pipeline
    if precomputed_batch_id is not None:
        await _check_precomputed_batch(
            session, model.room_id, precomputed_batch_id, is_shutdown
        )
    model.status = MODEL_STATUS_QUEUED
    message = stage_training(
        session, model, precomputed_batch_id=precomputed_batch_id
    )
    await session.flush()
    if should_commit:
        await commit_before_receipt(session)
        _logger.info(
            "ac_model_retrain_requested",
            "重训已入队",
            model_id=str(model_id),
        )
    return model, message


async def _check_precomputed_batch(
    session: AsyncSession,
    room_id: uuid.UUID,
    batch_id: uuid.UUID,
    is_shutdown: bool,
) -> None:
    """校验指定的预计算事件批次可用于当前训练任务。

    Args: session, room_id, batch_id, is_shutdown。
    """
    try:
        if is_shutdown:
            await require_precomputed_shutdown_batch(session, room_id, batch_id)
        else:
            await require_precomputed_batch(session, room_id, batch_id)
    except TrainingRejected as error:
        raise ModelConfigInvalid(str(error)) from error


def stage_training(
    session: AsyncSession,
    model: AcModel,
    *,
    precomputed_batch_id: uuid.UUID | None = None,
) -> TrainMessage:
    """保存训练请求及消息。Args: session, model, precomputed_batch_id。"""
    if model.training_pipeline_id is None:
        raise ModelConfigInvalid("请先绑定训练工作流")
    dispatch_id = uuid7()
    model.training_dispatch_id = dispatch_id
    message = ac_model_queue.new_message(
        model.id, dispatch_id, precomputed_batch_id=precomputed_batch_id
    )
    ac_dispatch.stage_dispatch(
        session, dispatch_id, ac_dispatch.TRAINING, message.to_fields()
    )
    return message


async def require_no_active_write(
    session: AsyncSession, model_id: uuid.UUID
) -> None:
    """确认模型当前没有进行中的发布写入。Args: session, model_id。"""
    if await ac_model_set_binding_crud.has_claim(session, model_id):
        raise PublicationNodeTaken("预测结果正在写入，请稍后再修改发布配置")


async def delete_model(
    session: AsyncSession, model_id: uuid.UUID, *, actor: str = "system"
) -> None:
    """删除模型（工件与折外预测级联跟走）。DELETE 必须幂等。

    Args: session, model_id, actor。
    """
    if await ac_selection.is_candidate(session, model_id):
        raise ModelConfigInvalid("该模型被开机择模配置引用，请先解除策略引用")
    model = await ac_model_crud.lock(session, model_id)
    if model is None:
        return
    await require_no_active_write(session, model_id)
    room_id = model.room_id
    await session.delete(model)
    await session.flush()
    await ac_room_model_timeline.sync_all_room_model_histories(
        session, room_id, actor=actor
    )


async def dispatch_training(
    stream: StreamLike,
    database: Sessions,
    *,
    target: StreamGroup,
    message: TrainMessage,
) -> None:
    """派发训练任务消息并在投递失败时标记模型失败。

    Args: stream, database, target, message。
    """
    if message.dispatch_id is not None:
        await ac_dispatch.publish_waiting(
            database,
            stream,
            {ac_dispatch.TRAINING: target.stream},
            (message.dispatch_id,),
        )
        return
    try:
        await ac_model_queue.publish_training(
            stream, target=target, message=message
        )
    except Exception as error:
        _logger.error(
            "ac_model_dispatch_failed",
            "训练任务未能入队，模型判失败",
            model_id=str(message.model_id),
            error=error,
        )
        await _open_and_fail(database, message.model_id)


async def _open_and_fail(database: Sessions, model_id: uuid.UUID) -> None:
    """在独立会话中将指定模型标记为投递失败。Args: database, model_id。"""
    try:
        async with database.session() as session:
            model = await ac_model_crud.lock(session, model_id)
            if model is not None:
                model.status = MODEL_STATUS_FAILED
                model.error = "训练任务未能入队，请重试"
    except Exception as error:  # pragma: no cover - 队列与库同时不可用
        _logger.error(
            "ac_model_dispatch_failure_unrecorded",
            "投递失败未能落库",
            model_id=str(model_id),
            error=error,
        )


def batch_stale_map(
    models: Sequence[AcModel],
    current_by_room: dict[uuid.UUID, tuple[uuid.UUID, str]],
) -> dict[uuid.UUID, bool]:
    """计算各模型相对于当前批次的过期状态。Args: models, current_by_room。"""
    found: dict[uuid.UUID, bool] = {}
    for model in models:
        current = current_by_room.get(model.room_id)
        if current is None:
            found[model.id] = False
        elif model.precomputed_batch_id is not None:
            found[model.id] = model.precomputed_batch_id != current[0]
        else:
            found[model.id] = (
                model.batch_fingerprint is not None
                and model.batch_fingerprint != current[1]
            )
    return found


async def current_batch_identities(
    session: AsyncSession, room_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, tuple[uuid.UUID, str]]:
    """一批房间的当前批次标识和指纹。

    Args: session, room_ids。
    """
    if not room_ids:
        return {}
    rows = await session.execute(
        select(
            AcStartupBatch.room_id,
            AcStartupBatch.id,
            AcStartupBatch.params_fingerprint,
        ).where(
            AcStartupBatch.room_id.in_(set(room_ids)),
            AcStartupBatch.is_current.is_(True),
        )
    )
    return {
        room_id: (batch_id, fingerprint)
        for room_id, batch_id, fingerprint in rows.tuples().all()
    }


async def _room_serials(
    session: AsyncSession, room_id: uuid.UUID
) -> frozenset[str]:
    """房间里全部机组的 serial。

    Args: session, room_id。
    """
    rows = await session.execute(
        select(AcUnit.serial).where(AcUnit.room_id == room_id)
    )
    return frozenset(rows.scalars().all())


def _normalized_sets(
    asked: Sequence[Sequence[str]], serials: frozenset[str]
) -> list[list[str]]:
    """校验并规整服务组合：非空、去重、serial 升序、必须是房间机组的子集。

    Args: asked, serials。
    """
    found: list[list[str]] = []
    seen: set[str] = set()
    for raw in asked:
        cleaned = sorted(set(raw))
        if not cleaned:
            raise ModelConfigInvalid("服务组合不能为空")
        unknown = [item for item in cleaned if item not in serials]
        if unknown:
            raise ModelConfigInvalid(
                f"组合里有不属于这个房间的机组：{'、'.join(unknown)}"
            )
        key = set_key(cleaned)
        if key in seen:
            raise ModelConfigInvalid(f"服务组合重复：{key}")
        seen.add(key)
        found.append(cleaned)
    return found

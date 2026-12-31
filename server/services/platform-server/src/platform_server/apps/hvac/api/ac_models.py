"""达标时长模型面：建、看、改、删、重训与试算。读 `ac:view`，写 `ac:manage`。

启用开机的配置与重训在提交后投递。仅关机配置创建后即可绑定工作流。
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.db import commit_before_receipt
from lib.errors import PermissionDenied
from lib.logging import get_logger
from lib.web import ApiResponse, Page, PageParams, ok, page_params
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.deps import (
    Dispatcher,
    WriteGate,
    get_dispatcher,
    get_hvac_timezone,
    get_manage_gate,
    get_session,
    get_sessions,
    get_workflow_inference,
    require,
)
from platform_server.apps.hvac.modeling.gating import reliability
from platform_server.apps.hvac.schemas import (
    AcModelCreateIn,
    AcModelOut,
    AcModelPatchIn,
    AcModelRetrainIn,
    ModelPredictionOut,
    PredictIn,
    PredictOut,
    RecommendEntryOut,
    RecommendIn,
    RecommendOut,
)
from platform_server.apps.hvac.schemas.ac_model import AcVersionAdoptIn
from platform_server.apps.hvac.services import (
    ac_model_predictor,
    ac_model_query,
    ac_model_service,
    ac_workflow_adoption,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_startup_query import parse_filters
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.modeling.services.hvac_training_run import (
    require_workflow_training,
)
from platform_server.apps.modeling.services.workflow_inference import (
    MODELING_PUBLISH,
)
from platform_server.settings import API_PREFIX

_logger = get_logger("platform.hvac.ac_models")

router = APIRouter(prefix=API_PREFIX, tags=["ac-models"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
TimezoneDep = Annotated[str, Depends(get_hvac_timezone)]
SessionsDep = Annotated[Sessions, Depends(get_sessions)]
InferenceDep = Annotated[WorkflowInference, Depends(get_workflow_inference)]
PageDep = Annotated[PageParams, Depends(page_params)]
DispatchDep = Annotated[Dispatcher, Depends(get_dispatcher)]
GateDep = Annotated[WriteGate, Depends(get_manage_gate)]
ViewDep = Annotated[CallerContext, Depends(require(AC_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(AC_MANAGE))]


class TrainingDeps:
    """预测配置创建与重训的事务、投递及幂等依赖。"""

    def __init__(
        self,
        session: SessionDep,
        timezone: TimezoneDep,
        dispatcher: DispatchDep,
        gate: GateDep,
    ) -> None:
        """初始化训练配置相关依赖。

        Args: session, timezone, dispatcher, gate。
        """
        self.session = session
        self.timezone = timezone
        self.dispatcher = dispatcher
        self.gate = gate


@router.get(
    "/ac-models",
    response_model=ApiResponse[list[AcModelOut]],
    summary="模型列表",
)
async def list_ac_models(
    session: SessionDep,
    timezone: TimezoneDep,
    _viewer: ViewDep,
    room_id: Annotated[uuid.UUID | None, Query()] = None,
) -> ApiResponse[list[AcModelOut]]:
    """查询模型列表（可按房间过滤），包含过期状态。

    Args: session, timezone, _viewer, room_id。
    """
    return ok(await _present_many(session, room_id=room_id, timezone=timezone))


@router.post(
    "/ac-models",
    response_model=ApiResponse[AcModelOut],
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        201: {
            "model": ApiResponse[AcModelOut],
            "description": "采用已训练版本或仅关机的配置已创建",
            "headers": {"Location": {"schema": {"type": "string"}}},
        }
    },
    summary="从已训练工作流创建预测配置，或登记首次训练",
)
async def create_ac_model(
    payload: AcModelCreateIn,
    response: Response,
    deps: Annotated[TrainingDeps, Depends()],
) -> ApiResponse[AcModelOut]:
    """创建房间预测配置或登记首次训练任务。Args: payload, response, deps。"""
    _require_version_permission(payload, deps.gate.caller)
    out = await deps.gate.run_once(
        endpoint="hvac_ac_model_create",
        model=AcModelOut,
        action=lambda: _create(payload, deps),
    )
    if out.status != "queued":
        response.status_code = status.HTTP_201_CREATED
        response.headers["Location"] = f"{API_PREFIX}/ac-models/{out.id}"
        return ok(out, message="预测配置已创建")
    return ok(out, message="训练已排队")


def _require_version_permission(
    payload: AcModelCreateIn, caller: CallerContext
) -> None:
    """校验采用固定工作流版本所需的发布权限。

    Args: payload, caller。
    """
    if (
        payload.startup_workflow_version_id
        or payload.shutdown_workflow_version_id
    ) and MODELING_PUBLISH not in caller.permissions:
        raise PermissionDenied("采用工作流版本需要建模发布权限")


async def _create(
    payload: AcModelCreateIn,
    deps: TrainingDeps,
) -> AcModelOut:
    """创建预测配置并在需要时安排训练任务投递。

    Args: payload, deps。
    """
    if payload.training_pipeline_id:
        require_workflow_training(frozenset(deps.gate.caller.permissions))
    model, message = await ac_model_service.create_model(
        deps.session, payload, created_by=deps.gate.caller.username
    )
    configuration = await ac_workflow_adoption.apply_versions(
        deps.session, model, payload, deps.timezone
    )
    out = await _present(
        deps.session,
        model.id,
        timezone=deps.timezone,
        configuration=configuration,
    )
    await commit_before_receipt(deps.session)
    _logger.info(
        "ac_model_created",
        "房间预测配置已创建",
        prediction_mode=payload.prediction_mode,
        model_id=str(model.id),
        room_id=str(payload.room_id),
    )
    if message is not None:
        deps.dispatcher.after_commit_training(message)
    return out


@router.get(
    "/ac-models/{model_id}",
    response_model=ApiResponse[AcModelOut],
    summary="模型详情",
)
async def get_ac_model(
    model_id: uuid.UUID,
    session: SessionDep,
    timezone: TimezoneDep,
    _viewer: ViewDep,
) -> ApiResponse[AcModelOut]:
    """查询单个模型的配置、评估结果与过期状态。

    Args: model_id, session, timezone, _viewer。
    """
    return ok(await _present(session, model_id, timezone=timezone))


@router.patch(
    "/ac-models/{model_id}",
    response_model=ApiResponse[AcModelOut],
    summary="改名、改描述或改服务组合",
)
async def patch_ac_model(
    model_id: uuid.UUID,
    payload: AcModelPatchIn,
    session: SessionDep,
    timezone: TimezoneDep,
    _manager: ManageDep,
) -> ApiResponse[AcModelOut]:
    """更新模型的名称、描述或服务组合配置。

    Args: model_id, payload, session, timezone, _manager。
    """
    await ac_model_service.patch_model(
        session,
        model_id,
        payload,
        actor=_manager.username,
        timezone=timezone,
    )
    return ok(
        await _present(session, model_id, timezone=timezone), message="已保存"
    )


@router.delete(
    "/ac-models/{model_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除模型",
)
async def delete_ac_model(
    model_id: uuid.UUID,
    session: SessionDep,
    manager: ManageDep,
) -> Response:
    """幂等删除指定模型及其关联预测记录。

    Args: model_id, session, manager。
    """
    await ac_model_service.delete_model(
        session, model_id, actor=manager.username
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/ac-models/{model_id}:adopt-version",
    response_model=ApiResponse[AcModelOut],
    summary="在现有房间配置采用已训练的固定版本",
)
async def adopt_ac_version(
    model_id: uuid.UUID,
    payload: AcVersionAdoptIn,
    deps: Annotated[TrainingDeps, Depends()],
) -> ApiResponse[AcModelOut]:
    """在现有房间配置中采用指定的已训练工作流版本。

    Args: model_id, payload, deps。
    """
    if MODELING_PUBLISH not in deps.gate.caller.permissions:
        raise PermissionDenied("采用工作流版本需要建模发布权限")

    return ok(
        await deps.gate.run_once(
            endpoint=f"hvac_ac_model_adopt.{model_id}",
            model=AcModelOut,
            action=lambda: _adopt_version(deps, model_id, payload),
        )
    )


async def _adopt_version(
    deps: TrainingDeps, model_id: uuid.UUID, payload: AcVersionAdoptIn
) -> AcModelOut:
    """更新配置采用的固定工作流版本并返回最新视图。

    Args: deps, model_id, payload。
    """
    configuration = await ac_workflow_adoption.update_version(
        deps.session,
        model_id,
        payload.version_id,
        deps.timezone,
        deps.gate.caller.username,
        should_commit=False,
    )
    out = await _present(
        deps.session,
        model_id,
        timezone=deps.timezone,
        configuration=configuration,
    )
    await commit_before_receipt(deps.session)
    return out


@router.post(
    "/ac-models/{model_id}:retrain",
    response_model=ApiResponse[AcModelOut],
    status_code=status.HTTP_202_ACCEPTED,
    summary="重训（入队）",
)
async def retrain_ac_model(
    model_id: uuid.UUID,
    deps: Annotated[TrainingDeps, Depends()],
    payload: AcModelRetrainIn | None = None,
) -> ApiResponse[AcModelOut]:
    """按当前配置发起幂等的模型重训排队。

    Args: model_id, deps, payload。
    """
    out = await deps.gate.run_once(
        endpoint=f"hvac_ac_model_retrain.{model_id}",
        model=AcModelOut,
        action=lambda: _retrain(deps, model_id, payload or AcModelRetrainIn()),
    )
    return ok(out, message="重训已排队")


async def _retrain(
    deps: TrainingDeps, model_id: uuid.UUID, payload: AcModelRetrainIn
) -> AcModelOut:
    """校验权限、发起重训排队并返回最新模型视图。

    Args: deps, model_id, payload。
    """
    require_workflow_training(frozenset(deps.gate.caller.permissions))
    _, message = await ac_model_service.request_retrain(
        deps.session,
        model_id,
        training_pipeline_id=payload.training_pipeline_id,
        precomputed_batch_id=payload.precomputed_batch_id,
        should_commit=False,
    )
    out = await _present(deps.session, model_id, timezone=deps.timezone)
    await commit_before_receipt(deps.session)
    _logger.info(
        "ac_model_retrain_requested",
        "重训已入队",
        model_id=str(model_id),
    )
    deps.dispatcher.after_commit_training(message)
    return out


@router.get(
    "/ac-models/{model_id}/predictions",
    response_model=ApiResponse[Page[ModelPredictionOut]],
    summary="折外预测与实际的逐条对比",
)
async def list_ac_model_predictions(
    model_id: uuid.UUID,
    session: SessionDep,
    params: PageDep,
    _viewer: ViewDep,
    running_set: Annotated[str | None, Query()] = None,
) -> ApiResponse[Page[ModelPredictionOut]]:
    """分页查询模型历史事件的预测与实际对比记录。

    Args: model_id, session, params, _viewer, running_set。
    """
    return ok(await _prediction_page(session, model_id, running_set, params))


@router.post(
    "/ac-models/{model_id}:predict",
    dependencies=[Depends(require(AC_VIEW))],
    response_model=ApiResponse[PredictOut],
    summary="试算：给一个假想开机条件出三分位达标时长",
)
async def predict_with_ac_model(
    model_id: uuid.UUID,
    payload: PredictIn,
    sessions: SessionsDep,
    timezone: TimezoneDep,
    inference: InferenceDep,
) -> ApiResponse[PredictOut]:
    """根据给定开机条件试算三分位达标时长。

    Args: model_id, payload, sessions, timezone, inference。
    """
    found = await ac_model_predictor.predict_with_workflow(
        sessions, model_id, payload, timezone=timezone, inference=inference
    )
    return ok(_predict_out(found))


@router.post(
    "/ac-models/{model_id}:recommend",
    dependencies=[Depends(require(AC_VIEW))],
    response_model=ApiResponse[RecommendOut],
    summary="推荐开机策略：全部服务组合同台比，最快达标者带推荐标",
)
async def recommend_with_ac_model(
    model_id: uuid.UUID,
    payload: RecommendIn,
    sessions: SessionsDep,
    timezone: TimezoneDep,
    inference: InferenceDep,
) -> ApiResponse[RecommendOut]:
    """对比各服务组合在给定条件下的达标预测并排序推荐。

    Args: model_id, payload, sessions, timezone, inference。
    """
    found = await ac_model_predictor.recommend_with_workflow(
        sessions, model_id, payload, timezone=timezone, inference=inference
    )
    return ok(_recommend_out(found))


async def _prediction_page(
    session: AsyncSession,
    model_id: uuid.UUID,
    running_set: str | None,
    params: PageParams,
) -> Page[ModelPredictionOut]:
    """校验模型存在并按条件查询单页预测对比结果。

    Args: session, model_id, running_set, params。
    """
    await ac_model_service.get_model(session, model_id)
    filters = parse_filters(None, running_set)
    return await ac_model_query.prediction_page(
        session,
        model_id=model_id,
        running_set=filters.running_set,
        params=params,
    )


async def _present(
    session: AsyncSession,
    model_id: uuid.UUID,
    *,
    timezone: str,
    configuration: RoomConfiguration | None = None,
) -> AcModelOut:
    """查询单个模型的对外展示数据。

    Args: session, model_id, timezone, configuration。
    """
    model, room, workshop = await ac_model_service.get_with_refs(
        session, model_id
    )
    stale = await ac_model_query.stale_flags(
        session,
        [model],
        timezone=timezone,
        configurations=(
            {model.room_id: configuration}
            if configuration is not None
            else None
        ),
    )
    return ac_model_query.to_model_out(
        model, room, workshop, is_batch_stale=stale[model.id]
    )


async def _present_many(
    session: AsyncSession, *, room_id: uuid.UUID | None, timezone: str
) -> list[AcModelOut]:
    """批量查询模型的对外展示数据。

    Args: session, room_id, timezone。
    """
    rows = await ac_model_service.list_with_refs(session, room_id=room_id)
    stale = await ac_model_query.stale_flags(
        session, [model for model, _, _ in rows], timezone=timezone
    )
    return [
        ac_model_query.to_model_out(
            model, room, workshop, is_batch_stale=stale[model.id]
        )
        for model, room, workshop in rows
    ]


def _predict_out(found: ac_model_predictor.PredictResult) -> PredictOut:
    """将试算结果转换为对外响应模型。

    Args: found。
    """
    width = (
        None
        if found.p90 is None or found.p10 is None
        else found.p90 - found.p10
    )
    return PredictOut(
        p10=found.p10,
        p50=found.p50,
        p90=found.p90,
        interval_width_minutes=width,
        instant_probability=found.instant_probability,
        reliability=reliability(width) if width is not None else None,
        is_in_serving_sets=found.is_in_serving_sets,
        is_dedicated=found.is_dedicated,
        trained_at=found.trained_at,
        selection_model_id=found.selection_model_id,
        workflow_model_version_id=found.workflow_model_version_id,
        effective_at=found.effective_at,
        compliance=list(found.compliance),
        timezone=found.timezone,
    )


def _recommend_out(
    found: ac_model_predictor.RecommendResult,
) -> RecommendOut:
    """将推荐结果转换为对外响应模型。

    Args: found。
    """
    return RecommendOut(
        items=[_recommend_entry_out(entry) for entry in found.entries],
        trained_at=found.trained_at,
        selection_model_id=found.selection_model_id,
        effective_at=found.effective_at,
        compliance=list(found.compliance),
        timezone=found.timezone,
    )


def _recommend_entry_out(
    entry: ac_model_predictor.RecommendEntry,
) -> RecommendEntryOut:
    """将单个服务组合的推荐结果转换为对外响应模型。

    Args: entry。
    """
    width = (
        None
        if entry.p90 is None or entry.p10 is None
        else entry.p90 - entry.p10
    )
    return RecommendEntryOut(
        running_set=list(entry.running_set),
        set_key=entry.set_key,
        p10=entry.p10,
        p50=entry.p50,
        p90=entry.p90,
        interval_width_minutes=width,
        instant_probability=entry.instant_probability,
        reliability=reliability(width) if width is not None else None,
        is_dedicated=entry.is_dedicated,
        is_recommended=entry.is_recommended,
        is_in_serving_sets=entry.is_in_serving_sets,
        workflow_model_version_id=entry.workflow_model_version_id,
    )

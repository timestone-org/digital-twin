"""空调模型的提前关机分析和定时训练配置。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.deps import (
    get_ac_source_reader,
    get_hvac_timezone,
    get_session,
    get_sessions,
    get_workflow_inference,
    require,
)
from platform_server.apps.hvac.schemas.ac_model_maintenance import (
    AcTrainingScheduleIn,
    AcTrainingScheduleOut,
    ShutdownAnalysisOut,
    ShutdownLossPredictIn,
    ShutdownLossPredictOut,
)
from platform_server.apps.hvac.schemas.ac_workflow_binding import (
    AcWorkflowBindingOut,
    AcWorkflowBindingsIn,
    AcWorkflowCandidateOut,
)
from platform_server.apps.hvac.schemas.common import UtcIn
from platform_server.apps.hvac.services import (
    ac_shutdown_analysis,
    ac_shutdown_loss,
    ac_training_schedule,
    ac_workflow,
    ac_workflow_shutdown,
)
from platform_server.apps.hvac.services.ac_model_service import get_model
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.modeling.services.hvac_training_run import (
    require_workflow_training,
)
from platform_server.apps.modeling.services.workflow_inference import (
    MODELING_PUBLISH,
    MODELING_VIEW,
)
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=API_PREFIX, tags=["ac-models"])
SessionDep = Annotated[AsyncSession, Depends(get_session)]
SessionsDep = Annotated[Sessions, Depends(get_sessions)]
ReaderDep = Annotated[AcSourceReader, Depends(get_ac_source_reader)]
ViewDep = Annotated[CallerContext, Depends(require(AC_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(AC_MANAGE))]
TimezoneDep = Annotated[str, Depends(get_hvac_timezone)]
InferenceDep = Annotated[
    ac_workflow.WorkflowInference, Depends(get_workflow_inference)
]
_WORKFLOWS = "/ac-models/{model_id}/workflow-bindings"


class ShutdownParams:
    """分析目标、向前读取天数与提前量余量。"""

    def __init__(
        self,
        target_at: UtcIn,
        lookback_days: Annotated[int, Query(ge=1, le=14)] = 7,
        margin_minutes: Annotated[int, Query(ge=0, le=180)] = 10,
        serial: Annotated[
            str | None, Query(min_length=1, max_length=64)
        ] = None,
    ) -> None:
        self.query = ac_shutdown_analysis.ShutdownQuery(
            target_at, lookback_days, margin_minutes, serial
        )


@router.get(
    "/ac-models/{model_id}/shutdown-analysis",
    response_model=ApiResponse[ShutdownAnalysisOut],
    summary="按历史全停观测分析可提前关机的时间",
    dependencies=[Depends(require(AC_VIEW))],
)
async def get_shutdown_analysis(
    model_id: uuid.UUID,
    request: Annotated[ShutdownParams, Depends()],
    sessions: SessionsDep,
    reader: ReaderDep,
    inference: InferenceDep,
) -> ApiResponse[ShutdownAnalysisOut]:
    result = await ac_workflow_shutdown.analyze(
        sessions, reader, model_id, request.query, inference
    )
    return ok(ShutdownAnalysisOut.model_validate(result))


@router.get(
    "/ac-models/{model_id}/training-schedule",
    response_model=ApiResponse[AcTrainingScheduleOut],
    summary="读取空调模型自学习周期与最近结果",
)
async def get_training_schedule(
    model_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[AcTrainingScheduleOut]:
    return ok(await ac_training_schedule.get_schedule(session, model_id))


@router.put(
    "/ac-models/{model_id}/training-schedule",
    response_model=ApiResponse[AcTrainingScheduleOut],
    summary="保存空调模型自学习周期",
)
async def put_training_schedule(
    model_id: uuid.UUID,
    payload: AcTrainingScheduleIn,
    session: SessionDep,
    manager: ManageDep,
) -> ApiResponse[AcTrainingScheduleOut]:
    if (
        payload.is_enabled
        and (await get_model(session, model_id)).training_pipeline_id
    ):
        require_workflow_training(frozenset(manager.permissions))
    return ok(
        await ac_training_schedule.save_schedule(session, model_id, payload)
    )


@router.get(
    _WORKFLOWS,
    response_model=ApiResponse[list[AcWorkflowBindingOut]],
    summary="读取空调预测工作流绑定",
)
async def get_workflow_bindings(
    model_id: uuid.UUID,
    session: SessionDep,
    viewer: ViewDep,
    timezone: TimezoneDep,
) -> ApiResponse[list[AcWorkflowBindingOut]]:
    return ok(
        await ac_workflow.list_bindings(
            session,
            model_id,
            timezone,
            should_show_metadata=MODELING_VIEW in viewer.permissions,
        )
    )


@router.put(
    _WORKFLOWS,
    response_model=ApiResponse[list[AcWorkflowBindingOut]],
    summary="保存空调预测工作流绑定",
    dependencies=[Depends(require(MODELING_PUBLISH))],
)
async def put_workflow_bindings(
    model_id: uuid.UUID,
    payload: AcWorkflowBindingsIn,
    session: SessionDep,
    manager: ManageDep,
    timezone: TimezoneDep,
) -> ApiResponse[list[AcWorkflowBindingOut]]:
    return ok(
        await ac_workflow.save_bindings(
            session,
            model_id,
            payload,
            timezone=timezone,
            actor=manager.username,
        )
    )


@router.get(
    "/ac-models/{model_id}/workflow-candidates",
    response_model=ApiResponse[list[AcWorkflowCandidateOut]],
    summary="列出可用的空调预测工作流版本",
    dependencies=[Depends(require(MODELING_VIEW))],
)
async def get_workflow_candidates(
    model_id: uuid.UUID,
    session: SessionDep,
    _viewer: ViewDep,
    timezone: TimezoneDep,
) -> ApiResponse[list[AcWorkflowCandidateOut]]:
    return ok(await ac_workflow.list_candidates(session, model_id, timezone))


@router.post(
    "/ac-models/{model_id}:predict-shutdown-loss",
    response_model=ApiResponse[ShutdownLossPredictOut],
    summary="依据关机前工况预测房间全停到首次失标的时间",
    dependencies=[Depends(require(AC_VIEW))],
)
async def predict_shutdown_loss(
    model_id: uuid.UUID,
    payload: ShutdownLossPredictIn,
    sessions: SessionsDep,
    reader: ReaderDep,
    inference: InferenceDep,
) -> ApiResponse[ShutdownLossPredictOut]:
    return ok(
        await ac_shutdown_loss.predict(
            sessions, reader, model_id, payload, inference
        )
    )

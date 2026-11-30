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
    get_session,
    get_sessions,
    require,
)
from platform_server.apps.hvac.schemas.ac_model_maintenance import (
    AcTrainingScheduleIn,
    AcTrainingScheduleOut,
    ShutdownAnalysisOut,
)
from platform_server.apps.hvac.schemas.common import UtcIn
from platform_server.apps.hvac.services import (
    ac_shutdown_analysis,
    ac_training_schedule,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=API_PREFIX, tags=["ac-models"])
SessionDep = Annotated[AsyncSession, Depends(get_session)]
SessionsDep = Annotated[Sessions, Depends(get_sessions)]
ReaderDep = Annotated[AcSourceReader, Depends(get_ac_source_reader)]
ViewDep = Annotated[CallerContext, Depends(require(AC_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(AC_MANAGE))]


class ShutdownParams:
    """分析目标、向前读取天数与提前量余量。"""

    def __init__(
        self,
        target_at: UtcIn,
        lookback_days: Annotated[int, Query(ge=1, le=14)] = 7,
        margin_minutes: Annotated[int, Query(ge=0, le=180)] = 10,
    ) -> None:
        self.query = ac_shutdown_analysis.ShutdownQuery(
            target_at, lookback_days, margin_minutes
        )


@router.get(
    "/ac-models/{model_id}/shutdown-analysis",
    response_model=ApiResponse[ShutdownAnalysisOut],
    summary="按历史全停观测分析可提前关机的时间",
)
async def get_shutdown_analysis(
    model_id: uuid.UUID,
    request: Annotated[ShutdownParams, Depends()],
    sessions: SessionsDep,
    reader: ReaderDep,
    _viewer: ViewDep,
) -> ApiResponse[ShutdownAnalysisOut]:
    result = await ac_shutdown_analysis.for_model(
        sessions, reader, model_id, request.query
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
    _manager: ManageDep,
) -> ApiResponse[AcTrainingScheduleOut]:
    return ok(
        await ac_training_schedule.save_schedule(session, model_id, payload)
    )

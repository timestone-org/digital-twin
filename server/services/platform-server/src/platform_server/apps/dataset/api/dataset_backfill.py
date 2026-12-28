"""提供台账历史回填任务的发起、进度查询与取消接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dataset.catalog import (
    DATASET_BACKFILL,
    DATASET_VIEW,
)
from platform_server.apps.dataset.deps import (
    WriteGate,
    get_backfill_gate,
    get_backfill_runner,
    get_session,
    require,
)
from platform_server.apps.dataset.schemas import (
    BackfillJobOut,
    BackfillStartIn,
)
from platform_server.apps.dataset.services import backfill_service
from platform_server.apps.dataset.services.backfill_service import (
    BackfillRunner,
)
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/dataset-tables", tags=["dataset-backfill"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(DATASET_VIEW))]
BackfillAuthDep = Annotated[CallerContext, Depends(require(DATASET_BACKFILL))]
GateDep = Annotated[WriteGate, Depends(get_backfill_gate)]
RunnerDep = Annotated[BackfillRunner, Depends(get_backfill_runner)]


@router.post(
    "/{table_id}/backfill",
    response_model=ApiResponse[BackfillJobOut],
    status_code=status.HTTP_202_ACCEPTED,
    summary="起一个历史回填任务",
)
async def start_backfill(
    table_id: uuid.UUID,
    payload: BackfillStartIn,
    session: SessionDep,
    runner: RunnerDep,
    gate: GateDep,
) -> ApiResponse[BackfillJobOut]:
    """发起台账历史回填任务并立即返回当前任务状态。

    Args: table_id, payload, session, runner, gate。
    """
    started = await gate.run_once(
        endpoint=f"dataset_backfill_start:{table_id}",
        model=BackfillJobOut,
        action=lambda: backfill_service.start_backfill(
            session, runner, table_id=table_id, payload=payload
        ),
    )
    return ok(started, message=started.message)


@router.get(
    "/{table_id}/backfill",
    response_model=ApiResponse[BackfillJobOut],
    summary="查回填进度",
)
async def read_backfill(
    table_id: uuid.UUID,
    session: SessionDep,
    runner: RunnerDep,
    _viewer: ViewDep,
) -> ApiResponse[BackfillJobOut]:
    """查询指定台账当前的回填任务进度，无任务时返回空数据。

    Args: table_id, session, runner, _viewer。
    """
    found = await backfill_service.read_progress(
        session, runner.jobs, table_id=table_id
    )
    if found is None:
        return ok(None, message="这张台账当前没有回填任务")
    return ok(found, message=found.message)


@router.delete(
    "/{table_id}/backfill",
    response_model=ApiResponse[BackfillJobOut],
    summary="取消正在跑的回填",
)
async def cancel_backfill(
    table_id: uuid.UUID,
    session: SessionDep,
    runner: RunnerDep,
    _caller: BackfillAuthDep,
) -> ApiResponse[BackfillJobOut]:
    """请求取消指定台账正在进行的历史回填任务。

    Args: table_id, session, runner, _caller。
    """
    cancelled = await backfill_service.cancel_backfill(
        session, runner.jobs, table_id=table_id
    )
    return ok(cancelled, message="已请求取消，当前这批跑完即停")

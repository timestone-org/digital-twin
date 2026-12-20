"""提供台账公式列重算任务的发起与进度查询接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dataset.catalog import DATASET_VIEW
from platform_server.apps.dataset.deps import (
    WriteGate,
    get_backfill_gate,
    get_recompute_runner,
    get_session,
    require,
)
from platform_server.apps.dataset.schemas import RecomputeIn, RecomputeJobOut
from platform_server.apps.dataset.services import (
    RecomputeRunner,
    recompute_service,
)
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/dataset-tables", tags=["dataset-recompute"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(DATASET_VIEW))]
GateDep = Annotated[WriteGate, Depends(get_backfill_gate)]
RunnerDep = Annotated[RecomputeRunner, Depends(get_recompute_runner)]


@router.post(
    "/{table_id}:recompute",
    response_model=ApiResponse[RecomputeJobOut],
    status_code=status.HTTP_202_ACCEPTED,
    summary="起一个重算公式列的任务",
)
async def start_recompute(
    table_id: uuid.UUID,
    payload: RecomputeIn,
    session: SessionDep,
    runner: RunnerDep,
    gate: GateDep,
) -> ApiResponse[RecomputeJobOut]:
    """发起指定台账公式列的重算任务。

    Args: table_id, payload, session, runner, gate。
    """
    started = await gate.run_once(
        endpoint=f"dataset_recompute_start:{table_id}",
        model=RecomputeJobOut,
        action=lambda: recompute_service.start_recompute(
            session, runner, table_id=table_id, payload=payload
        ),
    )
    return ok(started, message=started.message)


@router.get(
    "/{table_id}/recompute",
    response_model=ApiResponse[RecomputeJobOut],
    summary="查重算进度",
)
async def read_recompute(
    table_id: uuid.UUID,
    session: SessionDep,
    runner: RunnerDep,
    _viewer: ViewDep,
) -> ApiResponse[RecomputeJobOut]:
    """查询指定台账当前的重算任务进度，无任务时返回空数据。

    Args: table_id, session, runner, _viewer。
    """
    found = await recompute_service.read_recompute(
        session, runner, table_id=table_id
    )
    if found is None:
        return ok(None, message="这张台账当前没有重算任务")
    return ok(found, message=found.message)

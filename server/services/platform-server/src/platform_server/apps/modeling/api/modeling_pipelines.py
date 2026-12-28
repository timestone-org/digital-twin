"""提供流水线的查询、编辑、校验与运行发起接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, Page, ok
from platform_server.apps.modeling.api.canvas_format import (
    canvas_ok,
    negotiate_canvas,
)
from platform_server.apps.modeling.api.deletion import confirm
from platform_server.apps.modeling.catalog import MODELING_VIEW
from platform_server.apps.modeling.deps import (
    WriteGate,
    get_durable_manage_context,
    get_instance_write_context,
    get_manage_context,
    get_run_context,
    get_session,
    require,
    require_modeling_manage,
)
from platform_server.apps.modeling.schemas import (
    GraphCheckIn,
    GraphCheckOut,
    PipelineCreateIn,
    PipelineOut,
    PipelineSummaryOut,
    PipelineUpdateIn,
    RunOut,
    RunStartIn,
)
from platform_server.apps.modeling.schemas.deletion import (
    DeletionTarget,
    ModelingDeletionImpactOut,
    ModelingDeletionIn,
)
from platform_server.apps.modeling.schemas.pipeline import PipelineListQuery
from platform_server.apps.modeling.schemas.pipeline_folder import (
    PipelineMoveIn,
    PipelineMoveOut,
)
from platform_server.apps.modeling.services import (
    Actor,
    RunContext,
    deletion,
    pipeline_folder,
    pipeline_service,
    run_service,
)
from platform_server.apps.modeling.services.command_gate import (
    DurableModelingGate,
)
from platform_server.settings import API_PREFIX

router = APIRouter(
    dependencies=[Depends(negotiate_canvas)],
    prefix=f"{API_PREFIX}/modeling-pipelines",
    tags=["modeling-pipeline"],
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(MODELING_VIEW))]
ManageCallerDep = Annotated[CallerContext, Depends(require_modeling_manage)]
ManageDep = Annotated[WriteGate, Depends(get_manage_context)]
DurableManageDep = Annotated[
    DurableModelingGate, Depends(get_durable_manage_context)
]
RunDep = Annotated[RunContext, Depends(get_run_context)]
RunWriteDep = Annotated[
    DurableModelingGate, Depends(get_instance_write_context)
]


@router.get(
    "",
    response_model=ApiResponse[Page[PipelineSummaryOut]],
    summary="流水线列表",
)
async def list_pipelines(
    session: SessionDep,
    _viewer: ViewDep,
    query: Annotated[PipelineListQuery, Query()],
) -> ApiResponse[Page[PipelineSummaryOut]]:
    """按名称、编码或文件夹筛选工作流。Args: session, _viewer, query。"""
    return ok(await pipeline_service.list_pipelines(session, query))


@router.post(
    "",
    response_model=ApiResponse[PipelineOut],
    status_code=status.HTTP_201_CREATED,
    summary="创建流水线",
)
async def create_pipeline(
    payload: PipelineCreateIn,
    session: SessionDep,
    write: ManageDep,
) -> ApiResponse[PipelineOut]:
    """创建流水线。Args: payload, session, write。"""
    created = await write.run_once(
        endpoint="modeling.create_pipeline",
        model=PipelineOut,
        action=lambda: pipeline_service.create_pipeline(
            session,
            payload=payload,
            actor=Actor(
                user_id=str(write.caller.user_id), name=write.caller.username
            ),
        ),
    )
    return canvas_ok(created)


@router.post(
    ":move",
    response_model=ApiResponse[PipelineMoveOut],
    summary="批量移动工作流",
)
async def move_pipelines(
    payload: PipelineMoveIn, write: DurableManageDep
) -> ApiResponse[PipelineMoveOut]:
    """批量移动工作流至目标文件夹。Args: payload, write。"""
    return ok(
        await write.run_once(
            endpoint="modeling.move_pipelines",
            model=PipelineMoveOut,
            action=lambda: pipeline_folder.move_pipelines(
                write.session, payload
            ),
        )
    )


@router.get(
    "/{pipeline_id}",
    response_model=ApiResponse[PipelineOut],
    summary="流水线详情",
)
async def get_pipeline(
    pipeline_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[PipelineOut]:
    """查询指定流水线详情与完整图定义。Args: pipeline_id, session, _viewer。"""
    return ok(await pipeline_service.get_pipeline(session, pipeline_id))


@router.patch(
    "/{pipeline_id}",
    response_model=ApiResponse[PipelineOut],
    summary="保存流水线",
)
async def update_pipeline(
    pipeline_id: uuid.UUID,
    payload: PipelineUpdateIn,
    session: SessionDep,
    _caller: ManageCallerDep,
) -> ApiResponse[PipelineOut]:
    """保存流水线更新内容。Args: pipeline_id, payload, session, _caller。"""
    return ok(
        await pipeline_service.update_pipeline(
            session, pipeline_id=pipeline_id, payload=payload
        )
    )


@router.get(
    "/{pipeline_id}/deletion-impact",
    response_model=ApiResponse[ModelingDeletionImpactOut],
    summary="预览删除影响",
)
async def preview_deletion(
    pipeline_id: uuid.UUID, session: SessionDep, caller: ViewDep
) -> ApiResponse[ModelingDeletionImpactOut]:
    """预览删除流水线的影响范围。Args: pipeline_id, session, caller。"""
    return ok(
        await deletion.preview(
            session, DeletionTarget("pipeline", pipeline_id), caller
        )
    )


@router.post("/{pipeline_id}:delete", status_code=204, summary="确认删除")
async def confirm_deletion(
    pipeline_id: uuid.UUID,
    payload: ModelingDeletionIn,
    write: DurableManageDep,
) -> None:
    """确认删除指定流水线。Args: pipeline_id, payload, write。"""
    await confirm(write, DeletionTarget("pipeline", pipeline_id), payload)


@router.delete(
    "/{pipeline_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除流水线",
)
async def delete_pipeline(
    pipeline_id: uuid.UUID, session: SessionDep, caller: ManageCallerDep
) -> Response:
    """删除指定流水线。Args: pipeline_id, session, caller。"""
    await pipeline_service.delete_pipeline(
        session,
        pipeline_id,
        Actor(user_id=str(caller.user_id), name=caller.username),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{pipeline_id}:validate",
    response_model=ApiResponse[GraphCheckOut],
    summary="校验流水线",
)
async def validate_pipeline(
    pipeline_id: uuid.UUID,
    session: SessionDep,
    _caller: ManageCallerDep,
    payload: GraphCheckIn | None = None,
) -> ApiResponse[GraphCheckOut]:
    """校验指定流水线或请求体中的图定义。

    Args: pipeline_id, session, _caller, payload。
    """
    return ok(
        await pipeline_service.check_pipeline(
            session,
            pipeline_id,
            graph=None if payload is None else payload.graph,
        )
    )


@router.post(
    "/{pipeline_id}:run",
    response_model=ApiResponse[RunOut],
    status_code=status.HTTP_202_ACCEPTED,
    summary="发起运行",
)
async def start_run(
    pipeline_id: uuid.UUID,
    payload: RunStartIn,
    context: RunDep,
    write: RunWriteDep,
) -> ApiResponse[RunOut]:
    """发起一次流水线运行任务。

    Args: pipeline_id, payload, context, write。
    """
    run = await write.run_once(
        endpoint=f"modeling.run_pipeline.{pipeline_id}",
        model=RunOut,
        action=lambda: run_service.start_run(
            write.session,
            pipeline_id=pipeline_id,
            payload=payload,
            context=context,
        ),
    )
    return canvas_ok(run)

"""流水线 JSON 导入预检、独立导入与已保存图导出。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.modeling.api.canvas_format import (
    canvas_ok,
    negotiate_canvas,
)
from platform_server.apps.modeling.deps import (
    get_durable_manage_context,
    get_session,
    require_modeling_manage,
)
from platform_server.apps.modeling.schemas.pipeline import PipelineOut
from platform_server.apps.modeling.schemas.transfer import (
    PipelineImportIn,
    PipelineImportInspection,
    PipelineTransferDocument,
)
from platform_server.apps.modeling.services import pipeline_transfer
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
ManageCallerDep = Annotated[CallerContext, Depends(require_modeling_manage)]
ImportDep = Annotated[DurableModelingGate, Depends(get_durable_manage_context)]


@router.post(
    ":inspect-import",
    response_model=ApiResponse[PipelineImportInspection],
    summary="预检流水线 JSON",
)
async def inspect_import(
    payload: PipelineTransferDocument,
    session: SessionDep,
    _caller: ManageCallerDep,
) -> ApiResponse[PipelineImportInspection]:
    """预检流水线导出文档的兼容性与环境引用。

    Args: payload, session, _caller。
    """
    return ok(await pipeline_transfer.inspect_import(session, payload))


@router.post(
    ":import",
    response_model=ApiResponse[PipelineOut],
    status_code=status.HTTP_201_CREATED,
    summary="导入独立流水线",
)
async def import_pipeline(
    payload: PipelineImportIn, write: ImportDep
) -> ApiResponse[PipelineOut]:
    """将导出的文档导入为独立流水线。Args: payload, write。"""
    return canvas_ok(
        await write.run_once(
            endpoint="modeling.import_pipeline",
            model=PipelineOut,
            action=lambda: pipeline_transfer.import_pipeline(
                write.session,
                payload,
                write.actor,
            ),
        )
    )


@router.post(
    "/{pipeline_id}:export",
    response_model=ApiResponse[PipelineTransferDocument],
    summary="导出已保存流水线 JSON",
)
async def export_pipeline(
    pipeline_id: uuid.UUID, session: SessionDep, _caller: ManageCallerDep
) -> ApiResponse[PipelineTransferDocument]:
    """导出已保存流水线的定义与算子版本。

    Args: pipeline_id, session, _caller。
    """
    return ok(await pipeline_transfer.export_pipeline(session, pipeline_id))

"""工作流文件夹的管理入口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, Page, PageParams, ok, page_params
from platform_server.apps.modeling.catalog import MODELING_VIEW
from platform_server.apps.modeling.deps import (
    get_durable_manage_context,
    get_session,
    require,
)
from platform_server.apps.modeling.schemas.command import CommandResourceOut
from platform_server.apps.modeling.schemas.pipeline_folder import (
    PipelineFolderCreateIn,
    PipelineFolderOut,
    PipelineFolderRenameIn,
)
from platform_server.apps.modeling.services import pipeline_folder
from platform_server.apps.modeling.services.command_gate import (
    DurableModelingGate,
)
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/modeling-pipeline-folders", tags=["modeling-pipeline"]
)
SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(MODELING_VIEW))]
PageDep = Annotated[PageParams, Depends(page_params)]
ManageDep = Annotated[DurableModelingGate, Depends(get_durable_manage_context)]


@router.get(
    "",
    response_model=ApiResponse[Page[PipelineFolderOut]],
    summary="列出工作流文件夹",
)
async def list_folders(
    session: SessionDep, page: PageDep, _viewer: ViewDep
) -> ApiResponse[Page[PipelineFolderOut]]:
    """分页列出工作流文件夹。Args: session, page, _viewer。"""
    return ok(await pipeline_folder.list_folders(session, page))


@router.post(
    "",
    response_model=ApiResponse[PipelineFolderOut],
    status_code=status.HTTP_201_CREATED,
    summary="创建工作流文件夹",
)
async def create_folder(
    payload: PipelineFolderCreateIn,
    response: Response,
    write: ManageDep,
) -> ApiResponse[PipelineFolderOut]:
    """创建工作流文件夹。Args: payload, response, write。"""
    result = await write.run_once(
        endpoint="modeling.create_pipeline_folder",
        model=PipelineFolderOut,
        action=lambda: pipeline_folder.create_folder(write.session, payload),
    )
    response.headers["Location"] = f"{router.prefix}/{result.id}"
    return ok(result)


@router.patch(
    "/{folder_id}",
    response_model=ApiResponse[PipelineFolderOut],
    summary="重命名工作流文件夹",
)
async def rename_folder(
    folder_id: uuid.UUID, payload: PipelineFolderRenameIn, write: ManageDep
) -> ApiResponse[PipelineFolderOut]:
    """重命名指定工作流文件夹。Args: folder_id, payload, write。"""
    return ok(
        await write.run_once(
            endpoint=f"modeling.rename_pipeline_folder.{folder_id}",
            model=PipelineFolderOut,
            action=lambda: pipeline_folder.rename_folder(
                write.session, folder_id, payload.name
            ),
        )
    )


@router.delete(
    "/{folder_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除空工作流文件夹",
)
async def delete_folder(folder_id: uuid.UUID, write: ManageDep) -> None:
    """删除空的工作流文件夹。Args: folder_id, write。"""
    await write.run_once(
        endpoint=f"modeling.delete_pipeline_folder.{folder_id}",
        model=CommandResourceOut,
        action=lambda: pipeline_folder.delete_folder(write.session, folder_id),
    )

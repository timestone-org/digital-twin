"""模型版本文件夹的管理入口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, Page, PageParams, ok, page_params
from platform_server.apps.modeling.catalog import MODELING_VIEW
from platform_server.apps.modeling.deps import (
    get_publish_context,
    get_session,
    require,
)
from platform_server.apps.modeling.schemas.model import (
    ModelVersionFolderIn,
    ModelVersionFolderOut,
)
from platform_server.apps.modeling.services import model_folder
from platform_server.apps.modeling.services.command_gate import (
    DurableModelingGate,
)
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/modeling-model-versions/folders",
    tags=["modeling-model"],
)
SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(MODELING_VIEW))]
PageDep = Annotated[PageParams, Depends(page_params)]
PublishDep = Annotated[DurableModelingGate, Depends(get_publish_context)]


@router.get(
    "",
    response_model=ApiResponse[Page[ModelVersionFolderOut]],
    summary="模型文件夹列表",
)
async def list_folders(
    session: SessionDep, page: PageDep, _viewer: ViewDep
) -> ApiResponse[Page[ModelVersionFolderOut]]:
    """分页查询模型版本文件夹列表。Args: session, page, _viewer。"""
    return ok(await model_folder.list_folders(session, page))


@router.post(
    "",
    response_model=ApiResponse[ModelVersionFolderOut],
    status_code=status.HTTP_201_CREATED,
    summary="创建模型文件夹",
)
async def create_folder(
    payload: ModelVersionFolderIn, session: SessionDep, write: PublishDep
) -> ApiResponse[ModelVersionFolderOut]:
    """创建模型版本文件夹。Args: payload, session, write。"""
    return ok(
        await write.run_once(
            endpoint="modeling.create_model_folder",
            model=ModelVersionFolderOut,
            action=lambda: model_folder.create_folder(session, payload.name),
        )
    )


@router.patch(
    "/{folder_id}",
    response_model=ApiResponse[ModelVersionFolderOut],
    summary="重命名模型文件夹",
)
async def rename_folder(
    folder_id: uuid.UUID,
    payload: ModelVersionFolderIn,
    session: SessionDep,
    write: PublishDep,
) -> ApiResponse[ModelVersionFolderOut]:
    """重命名模型版本文件夹。Args: folder_id, payload, session, write。"""
    return ok(
        await write.run_once(
            endpoint=f"modeling.rename_model_folder.{folder_id}",
            model=ModelVersionFolderOut,
            action=lambda: model_folder.rename_folder(
                session, folder_id, payload.name
            ),
        )
    )

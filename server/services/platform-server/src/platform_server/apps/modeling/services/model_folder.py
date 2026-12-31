"""管理模型版本文件夹。"""

import uuid

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import Page, PageParams
from platform_server.apps.modeling.crud import folder
from platform_server.apps.modeling.errors import (
    ModelFolderNameTaken,
    ModelFolderNotFound,
)
from platform_server.apps.modeling.models.folder import ModelingVersionFolder
from platform_server.apps.modeling.schemas.model import ModelVersionFolderOut
from platform_server.apps.modeling.services.constraints import violates

_FOLDER_NAME = "uq_modeling_version_folders_name"  # 模型文件夹名称唯一约束


async def require_folder(
    session: AsyncSession, folder_id: uuid.UUID
) -> ModelingVersionFolder:
    """读取已存在的文件夹。Args: session, folder_id。"""
    found = await folder.get(session, folder_id)
    if found is None:
        raise ModelFolderNotFound("模型文件夹不存在")
    return found


async def list_folders(
    session: AsyncSession, params: PageParams
) -> Page[ModelVersionFolderOut]:
    """读取文件夹列表。Args: session, params。"""
    rows, total = await folder.page(session, params)
    return Page(
        items=[ModelVersionFolderOut.model_validate(row) for row in rows],
        page=params.page,
        size=params.size,
        total=total,
    )


async def create_folder(
    session: AsyncSession, name: str
) -> ModelVersionFolderOut:
    """创建文件夹。Args: session, name。"""
    row = ModelingVersionFolder(name=name)
    folder.add(session, row)
    return await _persist(session, row)


async def rename_folder(
    session: AsyncSession, folder_id: uuid.UUID, name: str
) -> ModelVersionFolderOut:
    """重命名文件夹。Args: session, folder_id, name。"""
    row = await require_folder(session, folder_id)
    row.name = name
    return await _persist(session, row)


async def _persist(
    session: AsyncSession, row: ModelingVersionFolder
) -> ModelVersionFolderOut:
    """持久化文件夹变更并校验名称唯一性。Args: session, row。"""
    try:
        await session.flush()
    except IntegrityError as error:
        if not violates(error, _FOLDER_NAME):
            raise
        raise ModelFolderNameTaken("已有同名模型文件夹") from error
    return ModelVersionFolderOut.model_validate(row)

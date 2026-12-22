"""管理工作流文件夹和整批归类。"""

import uuid

from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import DbErrorKind, classify_db_error
from lib.errors import ValidationFailed
from lib.web import Page, PageParams
from platform_server.apps.modeling.crud import pipeline_crud, pipeline_folder
from platform_server.apps.modeling.errors import (
    PipelineFolderNameTaken,
    PipelineFolderNotEmpty,
    PipelineFolderNotFound,
    PipelineNotFound,
)
from platform_server.apps.modeling.models.pipeline_folder import (
    ModelingPipelineFolder,
)
from platform_server.apps.modeling.schemas.command import CommandResourceOut
from platform_server.apps.modeling.schemas.pipeline_folder import (
    PipelineFolderCreateIn,
    PipelineFolderOut,
    PipelineMoveIn,
    PipelineMoveOut,
)
from platform_server.apps.modeling.services.constraints import violates

_SIBLING_NAME = "uq_modeling_pipeline_folders_parent_id_name"  # 同级重名约束


def _present(row: ModelingPipelineFolder, count: int) -> PipelineFolderOut:
    """将文件夹记录转换为对外输出模型。Args: row, count。"""
    return PipelineFolderOut(
        id=row.id,
        name=row.name,
        parent_id=row.parent_id,
        workflow_count=count,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


async def _persist(session: AsyncSession) -> None:
    """提交文件夹变更并映射同级重名与检查约束冲突。Args: session。"""
    try:
        await session.flush()
    except DBAPIError as error:
        classified = classify_db_error(error)
        if classified.kind == DbErrorKind.CHECK_VIOLATION:
            raise ValidationFailed("文件夹名称不符合长度或格式约束") from error
        if isinstance(error, IntegrityError) and violates(error, _SIBLING_NAME):
            raise PipelineFolderNameTaken("同一位置已有同名文件夹") from error
        raise


async def require_locked_folder(
    session: AsyncSession, folder_id: uuid.UUID
) -> ModelingPipelineFolder:
    """取可写文件夹或报不存在。Args: session, folder_id。"""
    row = await pipeline_folder.lock(session, folder_id)
    if row is None:
        raise PipelineFolderNotFound("工作流文件夹不存在")
    return row


async def list_folders(
    session: AsyncSession, params: PageParams
) -> Page[PipelineFolderOut]:
    """列出一页工作流文件夹。Args: session, params。"""
    rows, total = await pipeline_folder.page(session, params)
    return Page(
        items=[_present(row, count) for row, count in rows],
        page=params.page,
        size=params.size,
        total=total,
    )


async def create_folder(
    session: AsyncSession, payload: PipelineFolderCreateIn
) -> PipelineFolderOut:
    """在指定位置创建文件夹。Args: session, payload。"""
    if payload.parent_id is not None:
        await require_locked_folder(session, payload.parent_id)
    row = ModelingPipelineFolder(name=payload.name, parent_id=payload.parent_id)
    pipeline_folder.add(session, row)
    await _persist(session)
    return _present(row, 0)


async def rename_folder(
    session: AsyncSession, folder_id: uuid.UUID, name: str
) -> PipelineFolderOut:
    """重命名文件夹。Args: session, folder_id, name。"""
    row = await require_locked_folder(session, folder_id)
    row.name = name
    await _persist(session)
    return _present(
        row, await pipeline_folder.direct_workflow_count(session, row.id)
    )


async def delete_folder(
    session: AsyncSession, folder_id: uuid.UUID
) -> CommandResourceOut:
    """删除空文件夹。Args: session, folder_id。"""
    row = await pipeline_folder.lock(session, folder_id)
    if row is not None:
        if await pipeline_folder.contains_items(session, folder_id):
            raise PipelineFolderNotEmpty("请先移出工作流并处理子文件夹")
        await pipeline_folder.delete(session, row)
    return CommandResourceOut(id=folder_id)


async def move_pipelines(
    session: AsyncSession, payload: PipelineMoveIn
) -> PipelineMoveOut:
    """验证全部目标后整批移动工作流。Args: session, payload。"""
    if payload.folder_id is not None:
        await require_locked_folder(session, payload.folder_id)
    ids = set(payload.pipeline_ids)
    locations = await pipeline_crud.locked_locations(session, ids)
    if ids != locations.keys():
        raise PipelineNotFound("部分工作流不存在或无法整理")
    changed = [
        identity
        for identity, current_folder in locations.items()
        if current_folder != payload.folder_id
    ]
    if changed:
        await pipeline_crud.move(session, changed, payload.folder_id)
    return PipelineMoveOut(moved_count=len(changed))

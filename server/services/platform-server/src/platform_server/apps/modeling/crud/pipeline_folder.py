"""工作流文件夹及其直接内容的查询。"""

import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import PageParams
from platform_server.apps.modeling.crud.pipeline import workflow_is_instance
from platform_server.apps.modeling.models.pipeline import ModelingPipeline
from platform_server.apps.modeling.models.pipeline_folder import (
    ModelingPipelineFolder,
)


async def page(
    session: AsyncSession, params: PageParams
) -> tuple[list[tuple[ModelingPipelineFolder, int]], int]:
    """分页读取文件夹和各自的直接工作流数。Args: session, params。"""
    total = await session.scalar(
        select(func.count()).select_from(ModelingPipelineFolder)
    )
    counts = (
        select(func.count(ModelingPipeline.id))
        .where(
            ModelingPipeline.folder_id == ModelingPipelineFolder.id,
            ~workflow_is_instance(),
        )
        .correlate(ModelingPipelineFolder)
        .scalar_subquery()
    )
    rows = await session.execute(
        select(ModelingPipelineFolder, counts)
        .order_by(ModelingPipelineFolder.name, ModelingPipelineFolder.id)
        .offset(params.offset)
        .limit(params.size)
    )
    return [(row, count) for row, count in rows], total or 0


async def direct_workflow_count(
    session: AsyncSession, folder_id: uuid.UUID
) -> int:
    """读取一个文件夹的直接工作流数。Args: session, folder_id。"""
    count = await session.scalar(
        select(func.count(ModelingPipeline.id)).where(
            ModelingPipeline.folder_id == folder_id, ~workflow_is_instance()
        )
    )
    return count or 0


async def lock(
    session: AsyncSession, folder_id: uuid.UUID
) -> ModelingPipelineFolder | None:
    """串行化文件夹写入和内容移入。Args: session, folder_id。"""
    return await session.get(
        ModelingPipelineFolder,
        folder_id,
        with_for_update=True,
        populate_existing=True,
    )


async def contains_items(session: AsyncSession, folder_id: uuid.UUID) -> bool:
    """检查是否还有工作流或子文件夹。Args: session, folder_id。"""
    children = (
        select(ModelingPipelineFolder.id)
        .where(ModelingPipelineFolder.parent_id == folder_id)
        .exists()
    )
    workflows = (
        select(ModelingPipeline.id)
        .where(ModelingPipeline.folder_id == folder_id)
        .exists()
    )
    return bool(await session.scalar(select(children | workflows)))


def add(session: AsyncSession, row: ModelingPipelineFolder) -> None:
    session.add(row)


async def delete(session: AsyncSession, row: ModelingPipelineFolder) -> None:
    await session.delete(row)

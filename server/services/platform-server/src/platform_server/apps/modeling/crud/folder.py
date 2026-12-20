"""模型版本文件夹的分页和单行访问。"""

import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import PageParams
from platform_server.apps.modeling.models.folder import ModelingVersionFolder


async def page(
    session: AsyncSession, params: PageParams
) -> tuple[list[ModelingVersionFolder], int]:
    """分页读取版本文件夹及总数。Args: session, params。"""
    total = await session.scalar(
        select(func.count()).select_from(ModelingVersionFolder)
    )
    result = await session.scalars(
        select(ModelingVersionFolder)
        .order_by(ModelingVersionFolder.name, ModelingVersionFolder.id)
        .offset(params.offset)
        .limit(params.size)
    )
    return list(result.all()), total or 0


async def get(
    session: AsyncSession, folder_id: uuid.UUID
) -> ModelingVersionFolder | None:
    """按标识读取版本文件夹。Args: session, folder_id。"""
    return await session.get(ModelingVersionFolder, folder_id)


def add(session: AsyncSession, row: ModelingVersionFolder) -> None:
    """新增版本文件夹记录。Args: session, row。"""
    session.add(row)

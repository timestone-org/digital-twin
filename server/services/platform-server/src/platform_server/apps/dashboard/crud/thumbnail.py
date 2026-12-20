"""提供大屏缩略图的数据访问能力。"""

import uuid

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.dashboard.models import DashboardThumbnail


class ThumbnailCrud(CrudBase[DashboardThumbnail]):
    """管理大屏缩略图的数据访问对象。"""

    def __init__(self) -> None:
        """初始化缩略图数据访问对象。"""
        super().__init__(DashboardThumbnail)

    async def upsert(
        self, session: AsyncSession, *, dashboard_id: uuid.UUID, data: str
    ) -> DashboardThumbnail:
        """保存或替换指定大屏的缩略图并返回最新记录。

        Args: session, dashboard_id, data。
        """
        statement = (
            insert(DashboardThumbnail)
            .values(dashboard_id=dashboard_id, data=data)
            .on_conflict_do_update(
                index_elements=[DashboardThumbnail.dashboard_id],
                set_={"data": data, "updated_at": func.now()},
            )
        )
        await session.execute(statement)
        stored = await session.get(
            DashboardThumbnail, dashboard_id, populate_existing=True
        )
        if stored is None:  # pragma: no cover  # 写入后回读为空分支不可达
            raise RuntimeError("缩略图写入后回读为空")
        return stored

    async def pictured(
        self, session: AsyncSession, dashboard_ids: frozenset[uuid.UUID]
    ) -> frozenset[uuid.UUID]:
        """筛选指定大屏集合中已保存缩略图的大屏标识。

        Args: session, dashboard_ids。
        """
        if not dashboard_ids:
            return frozenset()
        rows = await session.execute(
            select(DashboardThumbnail.dashboard_id).where(
                DashboardThumbnail.dashboard_id.in_(dashboard_ids)
            )
        )
        return frozenset(rows.scalars().all())


thumbnail_crud = ThumbnailCrud()

"""提供大屏实体的数据访问能力。"""

import uuid

from sqlalchemy import Select, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardNode,
    DashboardProject,
)

SORTABLE = {  # 列表允许的排序字段
    "name": Dashboard.name,
    "created_at": Dashboard.created_at,
    "updated_at": Dashboard.updated_at,
}
DEFAULT_ORDER = (Dashboard.name.asc(), Dashboard.id.asc())  # 大屏默认排序


class DashboardCrud(CrudBase[Dashboard]):
    """管理大屏实体的数据访问对象。"""

    def __init__(self) -> None:
        """初始化大屏数据访问对象。"""
        super().__init__(Dashboard)

    async def get_locked(
        self, session: AsyncSession, dashboard_id: uuid.UUID
    ) -> Dashboard | None:
        """按标识获取大屏并在当前事务内锁定以读取最新状态。

        Args: session, dashboard_id。
        """
        rows = await session.execute(
            select(Dashboard)
            .where(Dashboard.id == dashboard_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return rows.scalar_one_or_none()

    async def node_counts(
        self, session: AsyncSession, dashboard_ids: frozenset[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """批量统计各指定大屏包含的节点数量。

        Args: session, dashboard_ids。
        """
        if not dashboard_ids:
            return {}
        rows = await session.execute(
            select(DashboardNode.dashboard_id, func.count())
            .where(DashboardNode.dashboard_id.in_(dashboard_ids))
            .group_by(DashboardNode.dashboard_id)
        )
        counts = dict.fromkeys(dashboard_ids, 0)
        for dashboard_id, total in rows.all():
            counts[dashboard_id] = int(total)
        return counts

    async def unpublished_targets(
        self, session: AsyncSession, dashboard_ids: set[uuid.UUID]
    ) -> list[tuple[uuid.UUID, str, str]]:
        """批量查询指定大屏中尚未公开的跳转目标及所属项目。

        Args: session, dashboard_ids。
        """
        if not dashboard_ids:
            return []
        rows = await session.execute(
            select(Dashboard.id, Dashboard.name, DashboardProject.name)
            .join(DashboardProject, DashboardProject.id == Dashboard.project_id)
            .where(
                Dashboard.id.in_(dashboard_ids),
                or_(
                    Dashboard.is_public.is_not(True),
                    Dashboard.public_token.is_(None),
                ),
            )
            .order_by(DashboardProject.name, *DEFAULT_ORDER)
        )
        return list(rows.tuples().all())

    async def count_by_project(
        self, session: AsyncSession, project_id: uuid.UUID
    ) -> int:
        """统计指定项目下的大屏数量。

        Args: session, project_id。
        """
        return await self.count(
            session,
            statement=select(Dashboard).where(
                Dashboard.project_id == project_id
            ),
        )

    @staticmethod
    def build_query(
        *, project_id: uuid.UUID | None, keyword: str | None
    ) -> Select[tuple[Dashboard]]:
        """按项目与关键字构造大屏列表查询条件。

        Args: project_id, keyword。
        """
        statement = select(Dashboard)
        if project_id is not None:
            statement = statement.where(Dashboard.project_id == project_id)
        if keyword:
            statement = statement.where(
                Dashboard.name.icontains(keyword, autoescape=True)
            )
        return statement


dashboard_crud = DashboardCrud()

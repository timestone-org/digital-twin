"""提供大屏项目的数据访问能力。"""

import uuid

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import (
    CrudBase,
    RowLockMode,
    dialect_name_of,
    icontains_ci,
    lock_rows,
)
from platform_server.apps.dashboard.models import Dashboard, DashboardProject

SORTABLE = {  # 列表允许的排序字段
    "name": DashboardProject.name,
    "created_at": DashboardProject.created_at,
}
# 项目列表默认排序规则
DEFAULT_ORDER = (DashboardProject.name.asc(), DashboardProject.id.asc())


class ProjectCrud(CrudBase[DashboardProject]):
    """管理大屏项目实体的数据访问对象。"""

    def __init__(self) -> None:
        """初始化项目数据访问对象。"""
        super().__init__(DashboardProject)

    async def get_locked(
        self,
        session: AsyncSession,
        project_id: uuid.UUID,
        *,
        is_deleting: bool = False,
        mode: RowLockMode | None = None,
    ) -> DashboardProject | None:
        """按标识获取项目并在当前事务内按锁模式加锁并刷新最新状态。

        Args: session, project_id, is_deleting, mode。
        """
        lock_mode = (
            mode
            if mode is not None
            else (
                RowLockMode.EXCLUSIVE if is_deleting else RowLockMode.KEY_SHARED
            )
        )
        statement = lock_rows(
            select(DashboardProject).where(DashboardProject.id == project_id),
            dialect_name=dialect_name_of(session),
            mode=lock_mode,
        ).execution_options(populate_existing=True)
        return await session.scalar(statement)

    async def dashboard_counts(
        self, session: AsyncSession, project_ids: frozenset[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """批量统计各指定项目下的大屏数量。

        Args: session, project_ids。
        """
        if not project_ids:
            return {}
        rows = await session.execute(
            select(Dashboard.project_id, func.count())
            .where(Dashboard.project_id.in_(project_ids))
            .group_by(Dashboard.project_id)
        )
        counts = dict.fromkeys(project_ids, 0)
        for project_id, total in rows.all():
            counts[project_id] = int(total)
        return counts

    @staticmethod
    def build_query(*, keyword: str | None) -> Select[tuple[DashboardProject]]:
        """按关键字构造项目列表查询条件。

        Args: keyword。
        """
        statement = select(DashboardProject)
        if keyword:
            statement = statement.where(
                icontains_ci(DashboardProject.name, keyword)
            )
        return statement


project_crud = ProjectCrud()

"""提供大屏画布节点的数据访问能力，并保持导出顺序稳定。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import Select, delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.dashboard.models import DashboardNode

NODE_ORDER = (  # 画布节点默认排序规则
    DashboardNode.parent_id.asc().nulls_first(),
    DashboardNode.z_index.asc(),
    DashboardNode.id.asc(),
)


class NodeCrud(CrudBase[DashboardNode]):
    """管理大屏画布节点的数据访问对象。"""

    def __init__(self) -> None:
        """初始化节点数据访问对象。"""
        super().__init__(DashboardNode)

    async def dashboard_id_of(
        self, session: AsyncSession, node_id: uuid.UUID
    ) -> uuid.UUID | None:
        """查询指定节点所属的大屏标识。

        Args: session, node_id。
        """
        rows = await session.execute(
            select(DashboardNode.dashboard_id).where(
                DashboardNode.id == node_id
            )
        )
        return rows.scalar_one_or_none()

    async def list_by_dashboard(
        self, session: AsyncSession, dashboard_id: uuid.UUID
    ) -> list[DashboardNode]:
        """按确定顺序查询指定大屏的全部画布节点。

        Args: session, dashboard_id。
        """
        rows = await session.execute(
            self.build_query(dashboard_id=dashboard_id).order_by(*NODE_ORDER)
        )
        return list(rows.scalars().all())

    async def delete_by_ids(
        self, session: AsyncSession, node_ids: Sequence[uuid.UUID]
    ) -> None:
        """按标识批量删除画布节点。

        Args: session, node_ids。
        """
        if not node_ids:
            return
        await session.execute(
            delete(DashboardNode).where(DashboardNode.id.in_(node_ids))
        )

    @staticmethod
    def build_query(*, dashboard_id: uuid.UUID) -> Select[tuple[DashboardNode]]:
        """构造按大屏筛选的节点列表查询条件。

        Args: dashboard_id。
        """
        return select(DashboardNode).where(
            DashboardNode.dashboard_id == dashboard_id
        )


node_crud = NodeCrud()

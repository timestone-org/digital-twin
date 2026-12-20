"""提供画布节点绑定关系的数据访问能力。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.dashboard.models import (
    DashboardBinding,
    DashboardNode,
)

BINDING_ORDER = (  # 绑定记录默认排序规则
    DashboardBinding.field_key.asc(),
    DashboardBinding.id.asc(),
)


class BindingCrud(CrudBase[DashboardBinding]):
    """管理画布节点绑定记录的数据访问对象。"""

    def __init__(self) -> None:
        """初始化绑定数据访问对象。"""
        super().__init__(DashboardBinding)

    async def dashboard_id_of(
        self, session: AsyncSession, binding_id: uuid.UUID
    ) -> uuid.UUID | None:
        """查询指定绑定所属的大屏标识。

        Args: session, binding_id。
        """
        rows = await session.execute(
            select(DashboardNode.dashboard_id)
            .join(
                DashboardBinding, DashboardBinding.node_id == DashboardNode.id
            )
            .where(DashboardBinding.id == binding_id)
        )
        return rows.scalar_one_or_none()

    async def list_by_nodes(
        self, session: AsyncSession, node_ids: Sequence[uuid.UUID]
    ) -> list[DashboardBinding]:
        """按确定顺序查询指定节点集合的全部绑定记录。

        Args: session, node_ids。
        """
        if not node_ids:
            return []
        rows = await session.execute(
            select(DashboardBinding)
            .where(DashboardBinding.node_id.in_(node_ids))
            .order_by(*BINDING_ORDER)
        )
        return list(rows.scalars().all())

    async def delete_by_ids(
        self, session: AsyncSession, binding_ids: Sequence[uuid.UUID]
    ) -> None:
        """按标识批量删除绑定记录。

        Args: session, binding_ids。
        """
        if not binding_ids:
            return
        await session.execute(
            delete(DashboardBinding).where(DashboardBinding.id.in_(binding_ids))
        )


binding_crud = BindingCrud()

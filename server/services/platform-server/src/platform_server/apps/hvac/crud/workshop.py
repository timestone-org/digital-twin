"""车间数据访问。"""

import uuid

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.hvac.models import AcUnit, Room, Workshop

# 支持排序的字段
SORTABLE = {"name": Workshop.name, "created_at": Workshop.created_at}
DEFAULT_ORDER = (Workshop.name.asc(),)  # 默认排序规则


class WorkshopCrud(CrudBase[Workshop]):
    """提供车间记录的数据访问操作。"""

    def __init__(self) -> None:
        """初始化车间数据访问对象。"""
        super().__init__(Workshop)

    async def room_counts(
        self, session: AsyncSession, workshop_ids: frozenset[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """批量查询各车间下的房间数量。

        Args: session, workshop_ids。
        """
        if not workshop_ids:
            return {}
        rows = await session.execute(
            select(Room.workshop_id, func.count())
            .where(Room.workshop_id.in_(workshop_ids))
            .group_by(Room.workshop_id)
        )
        counts = dict.fromkeys(workshop_ids, 0)
        for workshop_id, total in rows.all():
            counts[workshop_id] = int(total)
        return counts

    async def ac_unit_counts(
        self, session: AsyncSession, workshop_ids: frozenset[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """批量查询各车间下的空调数量。

        Args: session, workshop_ids。
        """
        if not workshop_ids:
            return {}
        rows = await session.execute(
            select(Room.workshop_id, func.count())
            .join(AcUnit, AcUnit.room_id == Room.id)
            .where(Room.workshop_id.in_(workshop_ids))
            .group_by(Room.workshop_id)
        )
        counts = dict.fromkeys(workshop_ids, 0)
        for workshop_id, total in rows.all():
            counts[workshop_id] = int(total)
        return counts

    @staticmethod
    def build_query(*, keyword: str | None) -> Select[tuple[Workshop]]:
        """按关键字构造车间列表查询。

        Args: keyword。
        """
        statement = select(Workshop)
        if keyword:
            statement = statement.where(
                Workshop.name.icontains(keyword, autoescape=True)
            )
        return statement


workshop_crud = WorkshopCrud()

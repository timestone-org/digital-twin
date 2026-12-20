"""提供空调机组记录的数据访问能力。"""

import uuid

from sqlalchemy import Select, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.hvac.models import AcUnit, Room
from platform_server.apps.hvac.schemas import AcUnitFilters

SORTABLE = {  # 允许排序的空调字段映射
    "serial": AcUnit.serial,
    "name": AcUnit.name,
    "created_at": AcUnit.created_at,
}
DEFAULT_ORDER = (AcUnit.serial.asc(),)  # 默认按序列号升序


class AcUnitCrud(CrudBase[AcUnit]):
    """提供空调机组记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化空调机组数据访问对象。"""
        super().__init__(AcUnit)

    async def list_by_ids(
        self, session: AsyncSession, ac_unit_ids: frozenset[uuid.UUID]
    ) -> list[AcUnit]:
        """按标识集合批量查询空调机组。

        Args: session, ac_unit_ids。
        """
        if not ac_unit_ids:
            return []
        result = await session.execute(
            select(AcUnit)
            .where(AcUnit.id.in_(ac_unit_ids))
            .execution_options(populate_existing=True)
        )
        return list(result.scalars().all())

    async def count_by_room(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> int:
        """统计指定房间内的空调机组数量。

        Args: session, room_id。
        """
        result = await session.execute(
            select(func.count())
            .select_from(AcUnit)
            .where(AcUnit.room_id == room_id)
        )
        return int(result.scalar_one())

    @staticmethod
    def build_query(filters: AcUnitFilters) -> Select[tuple[AcUnit]]:
        """按关键字与所属位置构造空调列表查询条件。

        Args: filters。
        """
        statement = select(AcUnit)
        if filters.workshop_id is not None:
            statement = statement.join(Room, Room.id == AcUnit.room_id).where(
                Room.workshop_id == filters.workshop_id
            )
        if filters.room_id is not None:
            statement = statement.where(AcUnit.room_id == filters.room_id)
        if filters.keyword:
            keyword = filters.keyword
            statement = statement.where(
                or_(
                    AcUnit.serial.icontains(keyword, autoescape=True),
                    AcUnit.name.icontains(keyword, autoescape=True),
                )
            )
        return statement


ac_unit_crud = AcUnitCrud()

"""提供房间记录及关联统计的数据访问能力。"""

import uuid
from dataclasses import dataclass

from sqlalchemy import Select, exists, func, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from platform_server.apps.hvac.errors import RoomNotFound
from platform_server.apps.hvac.models import (
    AcModel,
    AcShutdownBatch,
    AcShutdownExclusion,
    AcShutdownPrediction,
    AcShutdownPredictionBackfill,
    AcStartupBatch,
    AcStartupExclusion,
    AcStartupPrediction,
    AcStartupPredictionBackfill,
    AcUnit,
    Room,
    RoomShutdownModelHistory,
    RoomStartupModelHistory,
    Workshop,
)

SORTABLE = {"name": Room.name, "created_at": Room.created_at}  # 可排序字段
DEFAULT_ORDER = (Room.name.asc(),)  # 默认按名称升序


@dataclass(frozen=True)
class RoomLocation:
    """表示房间及其所属车间的名称信息。"""

    room_id: uuid.UUID
    room_name: str
    workshop_id: uuid.UUID
    workshop_name: str


class RoomCrud(CrudBase[Room]):
    """提供房间记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化房间数据访问对象。"""
        super().__init__(Room)

    async def require_and_lock(
        self,
        session: AsyncSession,
        room_id: uuid.UUID,
        *,
        should_share: bool = False,
    ) -> uuid.UUID:
        """校验指定房间存在并在当前事务内锁定其配置边界。

        Args: session, room_id, should_share。
        """
        result = await session.execute(
            select(Room.id)
            .where(Room.id == room_id)
            .with_for_update(read=should_share)
        )
        found = result.scalar_one_or_none()
        if found is None:
            raise RoomNotFound("房间不存在")
        return found

    async def lock_configuration(
        self,
        session: AsyncSession,
        room_ids: frozenset[uuid.UUID],
        *,
        should_share: bool = False,
    ) -> None:
        """按固定顺序锁定指定房间的配置边界。

        Args: session, room_ids, should_share。
        """
        if room_ids:
            await session.execute(
                select(Room.id)
                .where(Room.id.in_(room_ids))
                .order_by(Room.id)
                .with_for_update(read=should_share)
            )

    async def has_history(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> bool:
        """判断房间是否关联模型、抽取批次或排除记录。

        Args: session, room_id。
        """
        dependents = union_all(
            select(AcModel.id).where(AcModel.room_id == room_id),
            select(AcStartupBatch.id).where(AcStartupBatch.room_id == room_id),
            select(AcStartupExclusion.id).where(
                AcStartupExclusion.room_id == room_id
            ),
            select(AcStartupPrediction.id).where(
                AcStartupPrediction.room_id == room_id
            ),
            select(RoomStartupModelHistory.id).where(
                RoomStartupModelHistory.room_id == room_id
            ),
            select(AcStartupPredictionBackfill.id).where(
                AcStartupPredictionBackfill.room_id == room_id
            ),
            select(AcShutdownBatch.id).where(
                AcShutdownBatch.room_id == room_id
            ),
            select(AcShutdownExclusion.id).where(
                AcShutdownExclusion.room_id == room_id
            ),
            select(AcShutdownPrediction.id).where(
                AcShutdownPrediction.room_id == room_id
            ),
            select(RoomShutdownModelHistory.id).where(
                RoomShutdownModelHistory.room_id == room_id
            ),
            select(AcShutdownPredictionBackfill.id).where(
                AcShutdownPredictionBackfill.room_id == room_id
            ),
        )
        result = await session.execute(select(exists(dependents)))
        return bool(result.scalar_one())

    async def locations(
        self, session: AsyncSession, room_ids: frozenset[uuid.UUID]
    ) -> dict[uuid.UUID, RoomLocation]:
        """批量查询指定房间的车间与房间名称信息。

        Args: session, room_ids。
        """
        if not room_ids:
            return {}
        rows = await session.execute(
            select(Room.id, Room.name, Workshop.id, Workshop.name)
            .join(Workshop, Workshop.id == Room.workshop_id)
            .where(Room.id.in_(room_ids))
        )
        found: dict[uuid.UUID, RoomLocation] = {}
        for room_id, room_name, workshop_id, workshop_name in rows.all():
            found[room_id] = RoomLocation(
                room_id=room_id,
                room_name=room_name,
                workshop_id=workshop_id,
                workshop_name=workshop_name,
            )
        return found

    async def ac_unit_counts(
        self, session: AsyncSession, room_ids: frozenset[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """批量统计每个房间内的空调机组数量。

        Args: session, room_ids。
        """
        if not room_ids:
            return {}
        rows = await session.execute(
            select(AcUnit.room_id, func.count())
            .where(AcUnit.room_id.in_(room_ids))
            .group_by(AcUnit.room_id)
        )
        counts = dict.fromkeys(room_ids, 0)
        for room_id, total in rows.all():
            counts[room_id] = int(total)
        return counts

    async def count_by_workshop(
        self, session: AsyncSession, workshop_id: uuid.UUID
    ) -> int:
        """统计指定车间下的房间数量。

        Args: session, workshop_id。
        """
        result = await session.execute(
            select(func.count())
            .select_from(Room)
            .where(Room.workshop_id == workshop_id)
        )
        return int(result.scalar_one())

    @staticmethod
    def build_query(
        *, workshop_id: uuid.UUID | None, keyword: str | None
    ) -> Select[tuple[Room]]:
        """按车间与关键字构造房间列表查询条件。

        Args: workshop_id, keyword。
        """
        statement = select(Room)
        if workshop_id is not None:
            statement = statement.where(Room.workshop_id == workshop_id)
        if keyword:
            statement = statement.where(
                Room.name.icontains(keyword, autoescape=True)
            )
        return statement


room_crud = RoomCrud()

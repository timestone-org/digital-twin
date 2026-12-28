"""提供开机事件抽取批次与分片的数据访问能力。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import (
    CrudBase,
    update_matching,
    upsert_do_nothing,
    upsert_do_update,
    utc_now,
)
from lib.utils.ids import uuid7
from platform_server.apps.hvac.models import AcStartupBatch, AcStartupShard
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_RUNNING,
    SHARD_STATUS_PENDING,
)


class AcStartupBatchCrud(CrudBase[AcStartupBatch]):
    """提供抽取批次记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化抽取批次数据访问对象。"""
        super().__init__(AcStartupBatch)

    async def list_by_room(
        self, session: AsyncSession, room_id: uuid.UUID, *, limit: int
    ) -> list[AcStartupBatch]:
        """按创建时间倒序查询指定房间最近的抽取批次。

        Args: session, room_id, limit。
        """
        result = await session.execute(
            select(AcStartupBatch)
            .where(AcStartupBatch.room_id == room_id)
            .order_by(
                AcStartupBatch.created_at.desc(), AcStartupBatch.id.desc()
            )
            .limit(limit)
        )
        return list(result.scalars().all())

    async def lock(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> AcStartupBatch | None:
        """查询并锁定指定抽取批次记录至当前事务结束。

        Args: session, batch_id。
        """
        result = await session.execute(
            select(AcStartupBatch)
            .where(AcStartupBatch.id == batch_id)
            .with_for_update()
        )
        return result.scalar_one_or_none()

    async def find_current(
        self,
        session: AsyncSession,
        room_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> AcStartupBatch | None:
        """查询指定房间的当前批次，不存在时返回 None。

        Args: session, room_id, should_lock（是否锁定记录）。
        """
        statement = select(AcStartupBatch).where(
            AcStartupBatch.room_id == room_id,
            AcStartupBatch.is_current.is_(True),
        )
        if should_lock:
            statement = statement.with_for_update()
        result = await session.execute(statement)
        return result.scalar_one_or_none()

    async def rooms_with_current(
        self, session: AsyncSession
    ) -> list[uuid.UUID]:
        """按房间标识升序查询存在当前批次的全部房间。

        Args: session。
        """
        result = await session.execute(
            select(AcStartupBatch.room_id)
            .where(AcStartupBatch.is_current.is_(True))
            .order_by(AcStartupBatch.room_id.asc())
        )
        return list(result.scalars().all())

    async def find_running(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> AcStartupBatch | None:
        """查询指定房间正在执行的批次，不存在时返回 None。

        Args: session, room_id。
        """
        result = await session.execute(
            select(AcStartupBatch)
            .where(
                AcStartupBatch.room_id == room_id,
                AcStartupBatch.status == BATCH_STATUS_RUNNING,
            )
            .limit(1)
        )
        return result.scalars().first()

    async def promote_current(
        self, session: AsyncSession, batch: AcStartupBatch
    ) -> None:
        """将指定批次切换为所在房间的当前批次。

        Args: session, batch。
        """
        await session.flush()
        await session.execute(
            update(AcStartupBatch)
            .where(
                AcStartupBatch.room_id == batch.room_id,
                AcStartupBatch.id != batch.id,
                AcStartupBatch.is_current.is_(True),
            )
            .values(is_current=False, updated_at=utc_now())
        )
        batch.is_current = True
        await session.flush()

    async def prune(
        self, session: AsyncSession, room_id: uuid.UUID, *, keep: int
    ) -> list[uuid.UUID]:
        """仅保留指定房间最近的若干批次并返回被删除的批次标识。

        Args: session, room_id, keep。
        """
        keep_ids = list(
            await session.scalars(
                select(AcStartupBatch.id)
                .where(AcStartupBatch.room_id == room_id)
                .order_by(
                    AcStartupBatch.created_at.desc(), AcStartupBatch.id.desc()
                )
                .limit(keep)
            )
        )
        statement = select(AcStartupBatch.id).where(
            AcStartupBatch.room_id == room_id,
            AcStartupBatch.is_current.is_(False),
        )
        if keep_ids:
            statement = statement.where(AcStartupBatch.id.not_in(keep_ids))
        doomed = await session.execute(statement)
        batch_ids = list(doomed.scalars().all())
        if batch_ids:
            await session.execute(
                delete(AcStartupBatch).where(AcStartupBatch.id.in_(batch_ids))
            )
        return batch_ids


class AcStartupShardCrud(CrudBase[AcStartupShard]):
    """提供抽取分片记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化抽取分片数据访问对象。"""
        super().__init__(AcStartupShard)

    async def seed(
        self, session: AsyncSession, batch_id: uuid.UUID, months: Sequence[str]
    ) -> None:
        """为指定批次登记初始待执行分片。

        Args: session, batch_id, months。
        """
        if not months:
            return
        await upsert_do_nothing(
            session,
            AcStartupShard,
            [
                {
                    "id": uuid7(),
                    "batch_id": batch_id,
                    "month": month,
                    "status": SHARD_STATUS_PENDING,
                }
                for month in months
            ],
            index_elements=[AcStartupShard.batch_id, AcStartupShard.month],
        )

    async def mark(
        self,
        session: AsyncSession,
        shard: AcStartupShard,
        *,
        status: str,
        error: str | None = None,
    ) -> None:
        """按批次与月份覆盖更新分片状态与错误信息。

        Args: session, shard, status, error。
        """
        await upsert_do_update(
            session,
            AcStartupShard,
            {
                "id": uuid7(),
                "batch_id": shard.batch_id,
                "month": shard.month,
                "status": status,
                "error": error,
            },
            index_elements=[AcStartupShard.batch_id, AcStartupShard.month],
            set_={
                "status": status,
                "error": error,
                "updated_at": utc_now(),
            },
        )

    async def settle_pending(
        self,
        session: AsyncSession,
        shard: AcStartupShard,
        *,
        status: str,
        error: str | None = None,
    ) -> bool:
        """仅结算待执行状态的分片。Args: session, shard, status, error。"""
        updated = await update_matching(
            session,
            AcStartupShard,
            (
                AcStartupShard.batch_id == shard.batch_id,
                AcStartupShard.month == shard.month,
                AcStartupShard.status == SHARD_STATUS_PENDING,
            ),
            {"status": status, "error": error, "updated_at": utc_now()},
        )
        return updated > 0

    async def count_by_status(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> dict[str, int]:
        """统计指定批次下各状态的分片数量。

        Args: session, batch_id。
        """
        rows = await session.execute(
            select(AcStartupShard.status, func.count())
            .where(AcStartupShard.batch_id == batch_id)
            .group_by(AcStartupShard.status)
        )
        return {status: int(total) for status, total in rows.all()}

    async def count_by_status_many(
        self, session: AsyncSession, batch_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, dict[str, int]]:
        """批量统计多个批次下各状态的分片数量。

        Args: session, batch_ids。
        """
        unique_ids = list(dict.fromkeys(batch_ids))
        if not unique_ids:
            return {}
        rows = await session.execute(
            select(
                AcStartupShard.batch_id,
                AcStartupShard.status,
                func.count(),
            )
            .where(AcStartupShard.batch_id.in_(unique_ids))
            .group_by(AcStartupShard.batch_id, AcStartupShard.status)
        )
        counts: dict[uuid.UUID, dict[str, int]] = {
            batch_id: {} for batch_id in unique_ids
        }
        for batch_id, status, total in rows.all():
            counts.setdefault(batch_id, {})[status] = int(total)
        return counts

    async def list_by_batch(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> list[AcStartupShard]:
        """按月份升序查询指定批次的全部分片。

        Args: session, batch_id。
        """
        result = await session.execute(
            select(AcStartupShard)
            .where(AcStartupShard.batch_id == batch_id)
            .order_by(AcStartupShard.month.asc())
        )
        return list(result.scalars().all())


ac_startup_batch_crud = AcStartupBatchCrud()
ac_startup_shard_crud = AcStartupShardCrud()

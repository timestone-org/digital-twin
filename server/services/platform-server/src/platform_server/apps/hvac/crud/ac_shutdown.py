"""关机抽取批次与分片的数据访问。事件与人工排除在 `ac_shutdown_events.py`。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase, update_matching, upsert_do_nothing, utc_now
from lib.utils.ids import uuid7
from platform_server.apps.hvac.models import AcShutdownBatch, AcShutdownShard
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_RUNNING,
    SHARD_STATUS_PENDING,
)


class AcShutdownBatchCrud(CrudBase[AcShutdownBatch]):
    """`hvac_ac_shutdown_batches` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(AcShutdownBatch)

    async def list_by_room(
        self, session: AsyncSession, room_id: uuid.UUID, *, limit: int
    ) -> list[AcShutdownBatch]:
        """一个房间最近的若干个关机批次，最新的在前。

        Args: session, room_id, limit。
        """
        result = await session.execute(
            select(AcShutdownBatch)
            .where(AcShutdownBatch.room_id == room_id)
            .order_by(
                AcShutdownBatch.created_at.desc(), AcShutdownBatch.id.desc()
            )
            .limit(limit)
        )
        return list(result.scalars().all())

    async def lock(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> AcShutdownBatch | None:
        """加行锁读取关机批次，防止最后两片并发收尾。

        Args: session, batch_id。
        """
        result = await session.execute(
            select(AcShutdownBatch)
            .where(AcShutdownBatch.id == batch_id)
            .with_for_update()
        )
        return result.scalar_one_or_none()

    async def find_current(
        self,
        session: AsyncSession,
        room_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> AcShutdownBatch | None:
        """查询指定房间的当前关机批次，不存在时返回 None。

        Args: session, room_id, should_lock（是否锁定记录）。
        """
        statement = select(AcShutdownBatch).where(
            AcShutdownBatch.room_id == room_id,
            AcShutdownBatch.is_current.is_(True),
        )
        if should_lock:
            statement = statement.with_for_update()
        result = await session.execute(statement)
        return result.scalar_one_or_none()

    async def rooms_with_current(
        self, session: AsyncSession
    ) -> list[uuid.UUID]:
        """有关机当前批次的全部房间 ID，按升序排。Args: session。"""
        result = await session.execute(
            select(AcShutdownBatch.room_id)
            .where(AcShutdownBatch.is_current.is_(True))
            .order_by(AcShutdownBatch.room_id.asc())
        )
        return list(result.scalars().all())

    async def find_running(
        self, session: AsyncSession, room_id: uuid.UUID
    ) -> AcShutdownBatch | None:
        """取房间正在运行的关机批次。Args: session, room_id。"""
        result = await session.execute(
            select(AcShutdownBatch)
            .where(
                AcShutdownBatch.room_id == room_id,
                AcShutdownBatch.status == BATCH_STATUS_RUNNING,
            )
            .limit(1)
        )
        return result.scalars().first()

    async def promote_current(
        self, session: AsyncSession, batch: AcShutdownBatch
    ) -> None:
        """在同一事务内将新批次切换为房间当前关机批次。

        Args: session, batch。
        """
        await session.flush()
        await session.execute(
            update(AcShutdownBatch)
            .where(
                AcShutdownBatch.room_id == batch.room_id,
                AcShutdownBatch.id != batch.id,
                AcShutdownBatch.is_current.is_(True),
            )
            .values(is_current=False, updated_at=utc_now())
        )
        batch.is_current = True
        await session.flush()

    async def prune(
        self, session: AsyncSession, room_id: uuid.UUID, *, keep: int
    ) -> list[uuid.UUID]:
        """保留最近 keep 个关机批次且永不删除当前批次。

        Args: session, room_id, keep。
        """
        keep_ids = list(
            await session.scalars(
                select(AcShutdownBatch.id)
                .where(AcShutdownBatch.room_id == room_id)
                .order_by(
                    AcShutdownBatch.created_at.desc(), AcShutdownBatch.id.desc()
                )
                .limit(keep)
            )
        )
        statement = select(AcShutdownBatch.id).where(
            AcShutdownBatch.room_id == room_id,
            AcShutdownBatch.is_current.is_(False),
        )
        if keep_ids:
            statement = statement.where(AcShutdownBatch.id.not_in(keep_ids))
        doomed = await session.execute(statement)
        batch_ids = list(doomed.scalars().all())
        if batch_ids:
            await session.execute(
                delete(AcShutdownBatch).where(AcShutdownBatch.id.in_(batch_ids))
            )
        return batch_ids


class AcShutdownShardCrud(CrudBase[AcShutdownShard]):
    """`hvac_ac_shutdown_shards` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(AcShutdownShard)

    async def seed(
        self, session: AsyncSession, batch_id: uuid.UUID, months: Sequence[str]
    ) -> None:
        """为关机批次批量初始化待跑分片。Args: session, batch_id, months。"""
        if not months:
            return
        await upsert_do_nothing(
            session,
            AcShutdownShard,
            [
                {
                    "id": uuid7(),
                    "batch_id": batch_id,
                    "month": month,
                    "status": SHARD_STATUS_PENDING,
                }
                for month in months
            ],
            index_elements=[
                AcShutdownShard.batch_id,
                AcShutdownShard.month,
            ],
        )

    async def settle_pending(
        self,
        session: AsyncSession,
        shard: AcShutdownShard,
        *,
        status: str,
        error: str | None = None,
    ) -> bool:
        """只结算仍在等待的分片。Args: session, shard, status, error。"""
        updated = await update_matching(
            session,
            AcShutdownShard,
            (
                AcShutdownShard.batch_id == shard.batch_id,
                AcShutdownShard.month == shard.month,
                AcShutdownShard.status == SHARD_STATUS_PENDING,
            ),
            {"status": status, "error": error, "updated_at": utc_now()},
        )
        return updated > 0

    async def count_by_status(
        self, session: AsyncSession, batch_id: uuid.UUID
    ) -> dict[str, int]:
        """统计批次下各状态分片数。Args: session, batch_id。"""
        rows = await session.execute(
            select(AcShutdownShard.status, func.count())
            .where(AcShutdownShard.batch_id == batch_id)
            .group_by(AcShutdownShard.status)
        )
        return {status: int(total) for status, total in rows.all()}

    async def count_by_status_many(
        self, session: AsyncSession, batch_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, dict[str, int]]:
        """批量统计多个关机批次下各状态的分片数量。

        Args: session, batch_ids。
        """
        unique_ids = list(dict.fromkeys(batch_ids))
        if not unique_ids:
            return {}
        rows = await session.execute(
            select(
                AcShutdownShard.batch_id,
                AcShutdownShard.status,
                func.count(),
            )
            .where(AcShutdownShard.batch_id.in_(unique_ids))
            .group_by(AcShutdownShard.batch_id, AcShutdownShard.status)
        )
        counts: dict[uuid.UUID, dict[str, int]] = {
            batch_id: {} for batch_id in unique_ids
        }
        for batch_id, status, total in rows.all():
            counts.setdefault(batch_id, {})[status] = int(total)
        return counts


ac_shutdown_batch_crud = AcShutdownBatchCrud()
ac_shutdown_shard_crud = AcShutdownShardCrud()

"""提供开机事件分片集成测试使用的直接写入与读取辅助函数。"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import upsert_do_update, utc_now
from lib.utils.ids import uuid7
from platform_server.apps.hvac.models import AcStartupShard


async def mark_startup_shard(
    session: AsyncSession,
    shard: AcStartupShard,
    *,
    status: str,
    error: str | None = None,
) -> None:
    """按批次与月份覆盖更新开机分片状态与错误信息。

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


async def list_startup_shards_by_batch(
    session: AsyncSession, batch_id: uuid.UUID
) -> list[AcStartupShard]:
    """按月份升序查询指定批次的全部开机分片。

    Args: session, batch_id。
    """
    result = await session.execute(
        select(AcStartupShard)
        .where(AcStartupShard.batch_id == batch_id)
        .order_by(AcStartupShard.month.asc())
    )
    return list(result.scalars().all())

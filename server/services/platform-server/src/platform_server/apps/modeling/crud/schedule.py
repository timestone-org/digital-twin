"""定时规则的数据访问与到期认领。"""

import uuid
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.models import ModelingPipeline
from platform_server.apps.modeling.models.schedule import ModelingSchedule


async def clock(session: AsyncSession) -> datetime:
    """获取数据库当前时间戳。Args: session。"""
    value: object = (
        await session.execute(select(func.clock_timestamp()))
    ).scalar_one()
    if not isinstance(value, datetime):
        raise RuntimeError("database clock is unavailable")
    return value


async def get(
    session: AsyncSession, pipeline_id: uuid.UUID, *, should_lock: bool = False
) -> ModelingSchedule | None:
    """查询指定流水线的定时规则。Args: session, pipeline_id, should_lock。"""
    statement = select(ModelingSchedule).where(
        ModelingSchedule.pipeline_id == pipeline_id
    )
    if should_lock:
        statement = statement.with_for_update()
    return (await session.execute(statement)).scalar_one_or_none()


async def due(session: AsyncSession, now: datetime) -> ModelingSchedule | None:
    """认领一条已到期的定时训练规则。Args: session, now。"""
    statement = (
        select(ModelingPipeline.id)
        .join(
            ModelingSchedule,
            ModelingSchedule.pipeline_id == ModelingPipeline.id,
        )
        .where(ModelingSchedule.is_enabled, ModelingSchedule.next_run_at <= now)
        .order_by(ModelingSchedule.next_run_at, ModelingSchedule.pipeline_id)
        .limit(1)
        .with_for_update(of=ModelingPipeline, skip_locked=True)
    )
    identity = await session.scalar(statement)
    if identity is None:
        return None
    return await get(session, identity, should_lock=True)

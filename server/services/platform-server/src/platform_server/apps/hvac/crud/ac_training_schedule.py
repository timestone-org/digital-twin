"""按到期时间认领空调训练规则。"""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.models import AcModel, AcTrainingSchedule


async def lock_due(
    session: AsyncSession, now: datetime, limit: int
) -> list[AcModel]:
    """以模型为加锁顺序，复用手动训练的互斥点。"""
    statement = (
        select(AcModel)
        .join(AcTrainingSchedule, AcTrainingSchedule.model_id == AcModel.id)
        .where(
            AcTrainingSchedule.is_enabled,
            AcTrainingSchedule.next_run_at <= now,
            AcModel.prediction_mode.is_distinct_from("shutdown"),
        )
        .order_by(AcTrainingSchedule.next_run_at, AcTrainingSchedule.model_id)
        .limit(limit)
        .with_for_update(of=AcModel, skip_locked=True)
    )
    return list(await session.scalars(statement))

"""提供按到期时间认领空调模型训练调度规则的数据访问能力。"""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.models import AcModel, AcTrainingSchedule


async def lock_due(
    session: AsyncSession, now: datetime, limit: int
) -> list[AcModel]:
    """认领并锁定到期且启用的训练调度关联模型。

    Args: session, now, limit。
    """
    statement = (
        select(AcModel)
        .join(AcTrainingSchedule, AcTrainingSchedule.model_id == AcModel.id)
        .where(
            AcTrainingSchedule.is_enabled,
            AcTrainingSchedule.next_run_at <= now,
        )
        .order_by(AcTrainingSchedule.next_run_at, AcTrainingSchedule.model_id)
        .limit(limit)
        .with_for_update(of=AcModel, skip_locked=True)
    )
    return list(await session.scalars(statement))

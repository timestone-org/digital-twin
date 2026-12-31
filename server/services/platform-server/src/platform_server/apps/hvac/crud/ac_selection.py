"""提供单机择模策略引用查询能力。"""

import uuid

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.models import AcSelectionPolicy


async def is_candidate(session: AsyncSession, model_id: uuid.UUID) -> bool:
    """判断指定模型是否仍被择模策略引用。Args: session, model_id。"""
    policy = AcSelectionPolicy
    return bool(
        await session.scalar(
            select(
                select(policy.id)
                .where(
                    or_(
                        policy.balanced_id == model_id,
                        policy.recent_id == model_id,
                    )
                )
                .exists()
            )
        )
    )

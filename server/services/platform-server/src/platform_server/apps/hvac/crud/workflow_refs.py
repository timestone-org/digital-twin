"""提供空调模块固定分析版本引用的查询能力。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.models.workflow_binding import (
    AcWorkflowBinding,
    AcWorkflowCombinationBinding,
)


async def has_workflow_version_bindings(
    session: AsyncSession, version_ids: Sequence[uuid.UUID]
) -> bool:
    """检查指定固定版本是否被空调模型引用。Args: session, version_ids。"""
    if not version_ids:
        return False
    existing = select(AcWorkflowBinding.model_version_id).where(
        AcWorkflowBinding.model_version_id.in_(version_ids)
    )
    combinations = select(AcWorkflowCombinationBinding.model_version_id).where(
        AcWorkflowCombinationBinding.model_version_id.in_(version_ids)
    )
    return bool(
        await session.scalar(
            select(or_(existing.exists(), combinations.exists()))
        )
    )

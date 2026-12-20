"""提供空调模型固定工作流绑定的查询与替换能力。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.models.workflow_binding import (
    AcWorkflowBinding,
    AcWorkflowCombinationBinding,
)

type WorkflowBindingRow = AcWorkflowBinding | AcWorkflowCombinationBinding


async def list_for_model(
    session: AsyncSession, model_id: uuid.UUID
) -> list[WorkflowBindingRow]:
    """读取空调模型的全部固定工作流绑定。Args: session, model_id。"""
    units = await session.scalars(
        select(AcWorkflowBinding).where(AcWorkflowBinding.model_id == model_id)
    )
    groups = await session.scalars(
        select(AcWorkflowCombinationBinding).where(
            AcWorkflowCombinationBinding.model_id == model_id
        )
    )
    return [*units, *groups]


async def replace(
    session: AsyncSession,
    model_id: uuid.UUID,
    bindings: Sequence[WorkflowBindingRow],
) -> None:
    """使用新绑定集合覆盖模型的全部工作流绑定。

    Args: session, model_id, bindings。
    """
    await session.execute(
        delete(AcWorkflowBinding).where(AcWorkflowBinding.model_id == model_id)
    )
    await session.execute(
        delete(AcWorkflowCombinationBinding).where(
            AcWorkflowCombinationBinding.model_id == model_id
        )
    )
    session.add_all(bindings)
    await session.flush()

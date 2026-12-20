"""提供大屏局部编辑回执与目标节点的读写能力。"""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dashboard.models import DashboardNode, EditReceipt


async def find_receipt(
    session: AsyncSession, dashboard: UUID, caller: UUID, command: UUID
) -> EditReceipt | None:
    """查询指定大屏、调用者与命令对应的编辑回执。

    Args: session, dashboard, caller, command。
    """
    return await session.get(EditReceipt, (dashboard, caller, command))


async def edit_targets(
    session: AsyncSession, dashboard: UUID, identifiers: list[UUID]
) -> dict[UUID, DashboardNode]:
    """按标识批量获取指定大屏下的编辑目标节点。

    Args: session, dashboard, identifiers。
    """
    rows = await session.scalars(
        select(DashboardNode).where(
            DashboardNode.dashboard_id == dashboard,
            DashboardNode.id.in_(identifiers),
        )
    )
    return {node.id: node for node in rows}

"""大屏局部编辑回执及目标节点的读写。"""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dashboard.models import DashboardNode, EditReceipt


async def find_receipt(
    session: AsyncSession, dashboard: UUID, caller: UUID, command: UUID
) -> EditReceipt | None:
    return await session.get(EditReceipt, (dashboard, caller, command))


async def edit_targets(
    session: AsyncSession, dashboard: UUID, identifiers: list[UUID]
) -> dict[UUID, DashboardNode]:
    rows = await session.scalars(
        select(DashboardNode).where(
            DashboardNode.dashboard_id == dashboard,
            DashboardNode.id.in_(identifiers),
        )
    )
    return {node.id: node for node in rows}

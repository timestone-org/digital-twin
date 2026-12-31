"""提供大屏版本与节点结构摘要的读取能力。"""

from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import dialect_name_of, json_text
from platform_server.apps.dashboard.crud.node import node_order_for
from platform_server.apps.dashboard.errors import DashboardNotFound
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas.outline import (
    DashboardOutline,
    OutlineNode,
)


async def read_outline(
    session: AsyncSession, dashboard_id: UUID
) -> DashboardOutline:
    """读取指定大屏的版本信息与节点结构摘要。

    Args: session, dashboard_id。
    """
    node = DashboardNode
    dialect_name = dialect_name_of(session)
    count = (
        select(func.count(DashboardBinding.id))
        .where(DashboardBinding.node_id == node.id)
        .correlate(node)
        .scalar_subquery()
    )
    statement = (
        select(
            Dashboard.row_version,
            Dashboard.design_width,
            Dashboard.design_height,
            node.id,
            node.parent_id,
            node.client_key,
            node.module_type,
            func.left(
                json_text(node.config_json, "title", dialect_name=dialect_name),
                96,
            ).label("title"),
            node.x_px.label("x"),
            node.y_px.label("y"),
            node.width_px.label("w"),
            node.height_px.label("h"),
            node.z_index,
            node.is_visible,
            count.label("binding_count"),
        )
        .select_from(Dashboard)
        .outerjoin(node, node.dashboard_id == Dashboard.id)
        .where(Dashboard.id == dashboard_id)
        .order_by(*node_order_for(dialect_name))
    )
    rows = (await session.execute(statement)).mappings().all()
    if not rows:
        raise DashboardNotFound("大屏不存在")
    meta = rows[0]
    return DashboardOutline(
        id=dashboard_id,
        row_version=meta["row_version"],
        design_width=meta["design_width"],
        design_height=meta["design_height"],
        nodes=[
            OutlineNode.model_validate(row)
            for row in rows
            if row["id"] is not None
        ],
    )

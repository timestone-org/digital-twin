"""提供点位被大屏绑定引用情况的查询能力。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import dialect_name_of, json_text
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)


@dataclass(frozen=True)
class BoundDashboard:
    """表示绑定了指定点位的大屏及其引用统计。"""

    dashboard_id: uuid.UUID
    dashboard_name: str
    binding_count: int


async def dashboards_binding(
    session: AsyncSession, node_keys: Sequence[str]
) -> dict[str, list[BoundDashboard]]:
    """查询给定点位键各自被哪些大屏绑定及绑定数量。

    Args: session, node_keys。
    """
    if not node_keys:
        return {}
    dialect_name = dialect_name_of(session)
    point_key = case(
        (DashboardBinding.source_kind == "opcua", DashboardBinding.node_key),
        (
            DashboardBinding.source_kind == "archive",
            func.coalesce(
                json_text(
                    DashboardBinding.detail_json,
                    "node_key",
                    dialect_name=dialect_name,
                ),
                DashboardBinding.node_key,
            ),
        ),
        else_=None,
    )
    rows = await session.execute(
        select(point_key, Dashboard.id, Dashboard.name)
        .join(DashboardNode, DashboardBinding.node_id == DashboardNode.id)
        .join(Dashboard, DashboardNode.dashboard_id == Dashboard.id)
        .where(
            DashboardBinding.source_kind.in_(("opcua", "archive")),
            point_key.in_(list(node_keys)),
        )
        .order_by(Dashboard.name.asc(), Dashboard.id.asc())
    )
    counted: dict[str, dict[uuid.UUID, BoundDashboard]] = {}
    for node_key, dashboard_id, name in rows.all():
        found = counted.setdefault(str(node_key), {})
        seen = found.get(dashboard_id)
        found[dashboard_id] = BoundDashboard(
            dashboard_id=dashboard_id,
            dashboard_name=str(name),
            binding_count=1 if seen is None else seen.binding_count + 1,
        )
    return {key: list(value.values()) for key, value in counted.items()}

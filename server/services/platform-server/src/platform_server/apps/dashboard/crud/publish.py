"""提供大屏发布状态与实时绑定清单的只读查询能力。"""

import uuid
from collections.abc import Sequence
from typing import cast

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.source_kinds import (
    DATASET_SOURCE_KIND,
    REALTIME_SOURCE_KIND,
)


async def live_dashboard_ids(session: AsyncSession) -> list[uuid.UUID]:
    """查询全部现存大屏的标识列表。

    Args: session。
    """
    rows = await session.execute(select(Dashboard.id).order_by(Dashboard.id))
    return list(rows.scalars().all())


async def published_dashboards(
    session: AsyncSession,
) -> list[tuple[uuid.UUID, str]]:
    """查询当前已公开的大屏及其访问令牌列表。

    Args: session。
    """
    rows = await session.execute(
        select(Dashboard.id, Dashboard.public_token)
        .where(
            Dashboard.is_public.is_(True),
            Dashboard.public_token.is_not(None),
        )
        .order_by(Dashboard.id)
    )
    return [
        (row.id, row.public_token)
        for row in rows.all()
        if row.public_token is not None
    ]


async def versions_of(
    session: AsyncSession, dashboard_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """批量查询指定大屏的当前版本，忽略已不存在的大屏。

    Args: session, dashboard_ids。
    """
    if not dashboard_ids:
        return {}
    rows = await session.execute(
        select(Dashboard.id, Dashboard.row_version).where(
            Dashboard.id.in_(list(dashboard_ids))
        )
    )
    return {row.id: row.row_version for row in rows.all()}


async def realtime_node_keys_of(
    session: AsyncSession, dashboard_id: uuid.UUID
) -> list[str]:
    """查询指定大屏所有实时绑定去重后的点位标识列表。

    Args: session, dashboard_id。
    """
    node_keys, _dataset_keys = await binding_keys_of(session, dashboard_id)
    return node_keys


async def binding_keys_of(
    session: AsyncSession, dashboard_id: uuid.UUID
) -> tuple[list[str], list[str]]:
    """一次查询获取指定大屏的实时点位键与台账列绑定键集合。

    Args: session, dashboard_id。
    """
    rows = await session.execute(
        select(
            DashboardBinding.source_kind,
            DashboardBinding.node_key,
            DashboardBinding.detail_json,
        )
        .join(DashboardNode, DashboardBinding.node_id == DashboardNode.id)
        .where(
            DashboardNode.dashboard_id == dashboard_id,
            DashboardBinding.source_kind.in_(
                (REALTIME_SOURCE_KIND, DATASET_SOURCE_KIND)
            ),
        )
    )
    node_keys: set[str] = set()
    dataset_keys: set[str] = set()
    for source_kind, node_key, detail_json in rows.all():
        if source_kind == REALTIME_SOURCE_KIND and node_key:
            node_keys.add(node_key)
        elif source_kind == DATASET_SOURCE_KIND and isinstance(
            detail_json, dict
        ):
            detail = cast(dict[str, object], detail_json)
            raw_key = detail.get("dataset_key")
            if isinstance(raw_key, str) and raw_key:
                dataset_keys.add(raw_key)
    return sorted(node_keys), sorted(dataset_keys)


async def dataset_keys_of(
    session: AsyncSession, dashboard_id: uuid.UUID
) -> list[str]:
    """查询指定大屏所有台账绑定去重后的台账列键列表。

    Args: session, dashboard_id。
    """
    rows = await session.execute(
        select(DashboardBinding.detail_json)
        .join(DashboardNode, DashboardBinding.node_id == DashboardNode.id)
        .where(
            DashboardNode.dashboard_id == dashboard_id,
            DashboardBinding.source_kind == DATASET_SOURCE_KIND,
        )
    )
    dataset_keys: set[str] = set()
    for detail_json in rows.scalars().all():
        if isinstance(detail_json, dict):
            detail = cast(dict[str, object], detail_json)
            raw_key = detail.get("dataset_key")
            if isinstance(raw_key, str) and raw_key:
                dataset_keys.add(raw_key)
    return sorted(dataset_keys)

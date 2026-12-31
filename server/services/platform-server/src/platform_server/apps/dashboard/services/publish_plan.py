"""提供大屏实时发布计划及其版本状态查询能力。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from platform_server.apps.collect.services.snapshot_source import (
    group_by_source,
)
from platform_server.apps.dashboard.crud import publish_crud

_DATASET_KEY_PARTS = 3  # 台账列身份分段数
_DATASET_PREFIX = "ds"  # 台账列身份前缀


def _dataset_codes_of(dataset_keys: Sequence[str]) -> frozenset[str]:
    """从台账列绑定键集合提取去重后的台账编码集合。Args: dataset_keys。"""
    codes: set[str] = set()
    for dataset_key in dataset_keys:
        parts = dataset_key.split(":")
        if (
            len(parts) == _DATASET_KEY_PARTS
            and parts[0] == _DATASET_PREFIX
            and parts[1]
            and parts[2]
        ):
            codes.add(parts[1])
    return frozenset(codes)


@dataclass(frozen=True)
class DashboardPlan:
    """描述单张大屏当前需发布的点位集合、台账键集合、行版本与关联标识。"""

    row_version: int
    node_keys: tuple[str, ...]
    dataset_keys: tuple[str, ...] = ()
    source_ids: frozenset[uuid.UUID] = field(init=False)
    dataset_codes: frozenset[str] = field(init=False)

    def __post_init__(self) -> None:
        """根据点位键与台账键集合派生关联的数据源与台账编码集合。"""
        object.__setattr__(
            self, "source_ids", frozenset(group_by_source(self.node_keys))
        )
        object.__setattr__(
            self, "dataset_codes", _dataset_codes_of(self.dataset_keys)
        )


@dataclass(frozen=True)
class PlanLookup:
    """表示单张大屏发布计划的查询结果及重载标记。"""

    plan: DashboardPlan | None
    is_reloaded: bool


class PlanSource(Protocol):
    """定义批量查询大屏发布计划的只读协议。"""

    async def load_many(
        self,
        dashboard_ids: Sequence[uuid.UUID],
        cached: Mapping[uuid.UUID, DashboardPlan],
    ) -> dict[uuid.UUID, PlanLookup]:
        """批量加载指定大屏的发布计划。

        Args: dashboard_ids, cached。
        """
        ...


class DashboardIndex(Protocol):
    """定义现存大屏标识清单的只读查询协议。"""

    async def live_ids(self) -> list[uuid.UUID]:
        """返回当前存在的大屏标识列表。"""
        ...


@dataclass(frozen=True)
class DatabaseDashboardIndex:
    """提供基于业务数据库的大屏标识清单查询。"""

    database: Database

    async def live_ids(self) -> list[uuid.UUID]:
        """查询当前存在的全部大屏标识。"""
        async with self.database.session() as session:
            return await publish_crud.live_dashboard_ids(session)


@dataclass(frozen=True)
class DatabasePlanSource:
    """提供基于业务数据库的大屏发布计划批量查询。"""

    database: Database

    async def load_many(
        self,
        dashboard_ids: Sequence[uuid.UUID],
        cached: Mapping[uuid.UUID, DashboardPlan],
    ) -> dict[uuid.UUID, PlanLookup]:
        """批量加载指定大屏的发布计划并复用未变更的计划。

        Args: dashboard_ids, cached。
        """
        if not dashboard_ids:
            return {}
        async with self.database.session() as session:
            versions = await publish_crud.versions_of(session, dashboard_ids)
            lookups: dict[uuid.UUID, PlanLookup] = {}
            for dashboard_id in dashboard_ids:
                lookups[dashboard_id] = await _lookup_of(
                    session,
                    dashboard_id,
                    row_version=versions.get(dashboard_id),
                    cached=cached.get(dashboard_id),
                )
        return lookups


async def _lookup_of(
    session: AsyncSession,
    dashboard_id: uuid.UUID,
    *,
    row_version: int | None,
    cached: DashboardPlan | None,
) -> PlanLookup:
    """构造单张大屏的发布计划查询结果。

    Args: session, dashboard_id, row_version, cached。
    """
    if row_version is None:
        return PlanLookup(plan=None, is_reloaded=False)
    if cached is not None and cached.row_version == row_version:
        return PlanLookup(plan=cached, is_reloaded=False)
    node_keys, dataset_keys = await publish_crud.binding_keys_of(
        session, dashboard_id
    )
    return PlanLookup(
        plan=DashboardPlan(
            row_version=row_version,
            node_keys=tuple(node_keys),
            dataset_keys=tuple(dataset_keys),
        ),
        is_reloaded=True,
    )

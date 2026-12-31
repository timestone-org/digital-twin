"""提供大屏发布计划测试所需的节点造件、绑点与计划查询辅助函数。"""

import contextlib
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass

import httpx
from conftest import SEEDED_SOURCE_ID
from sqlalchemy.ext.asyncio import AsyncSession

from integration.dashboard_helpers import (
    DASHBOARDS_URL,
    HTTP_CREATED,
    NODES_URL,
    data_of,
    make_dashboard,
    make_project,
    node_body,
)
from platform_server.apps.dashboard.services.publish_plan import (
    DashboardPlan,
    DatabasePlanSource,
    PlanLookup,
)

KNOWN_KEY = f"{SEEDED_SOURCE_ID}:outlet_temp"  # 已知测点键
ANOTHER_KEY = f"{SEEDED_SOURCE_ID}:inlet_temp"  # 备用测点键


@dataclass(frozen=True)
class SessionDatabase:
    """封装测试会话为数据库访问接口的轻量适配器。"""

    session_in_use: AsyncSession

    @contextlib.asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """提供当前测试会话上下文。"""
        yield self.session_in_use


async def make_twin_node(client: httpx.AsyncClient) -> tuple[str, str]:
    """创建测试大屏及可绑点的视图节点。

    Args: client。
    """
    project_id = await make_project(client, name="发布面项目")
    dashboard = await make_dashboard(client, project_id=project_id)
    dashboard_id = str(dashboard["id"])
    response = await client.post(
        f"{DASHBOARDS_URL}/{dashboard_id}/nodes",
        json=node_body(module_type="twin-view"),
    )
    assert response.status_code == HTTP_CREATED
    return dashboard_id, str(data_of(response)["id"])


async def bind(
    client: httpx.AsyncClient,
    node_id: str,
    field_key: str,
    source_kind: str,
    node_key: str,
) -> None:
    """为节点槽位绑定指定来源的点位。

    Args: client, node_id, field_key, source_kind, node_key。
    """
    body = {
        "field_key": field_key,
        "source_kind": source_kind,
        "node_key": node_key,
    }
    if source_kind == "archive":
        body["detail_json"] = {
            "node_key": node_key,
            "range": {"last_window": "1h"},
        }
    response = await client.post(f"{NODES_URL}/{node_id}/bindings", json=body)
    assert response.status_code == HTTP_CREATED


async def load_one(
    plans: DatabasePlanSource,
    dashboard_id: uuid.UUID,
    cached: DashboardPlan | None = None,
) -> PlanLookup:
    """查询单张大屏对应的发布计划。

    Args: plans, dashboard_id, cached。
    """
    lookups = await plans.load_many(
        [dashboard_id], {} if cached is None else {dashboard_id: cached}
    )
    return lookups[dashboard_id]

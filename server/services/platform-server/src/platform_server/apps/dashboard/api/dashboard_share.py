"""提供大屏发布态查询、发布与取消发布接口，均需 `dashboard:manage` 权限。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_MANAGE,
    DASHBOARD_VIEW,
)
from platform_server.apps.dashboard.deps import (
    WriteContext,
    get_manage_context,
    get_session,
    require,
)
from platform_server.apps.dashboard.schemas.share import (
    DashboardPublicationStateOut,
    DashboardShareOut,
)
from platform_server.apps.dashboard.services import share_service
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/dashboards", tags=["dashboard"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ManageDep = Annotated[WriteContext, Depends(get_manage_context)]
ManagerDep = Annotated[CallerContext, Depends(require(DASHBOARD_MANAGE))]


@router.get(
    "/{dashboard_id}/publication",
    response_model=ApiResponse[DashboardPublicationStateOut],
    summary="读大屏发布态",
)
async def read_dashboard_publication(
    dashboard_id: uuid.UUID, session: SessionDep, manager: ManagerDep
) -> ApiResponse[DashboardPublicationStateOut]:
    """读取大屏发布态与公开链接；具查看权限时附带未公开的跳转目标。

    Args: dashboard_id, session, manager。
    """
    return ok(
        await share_service.get_publication(
            session,
            dashboard_id=dashboard_id,
            can_view_targets=DASHBOARD_VIEW in manager.permissions,
        )
    )


@router.post(
    "/{dashboard_id}:publish",
    response_model=ApiResponse[DashboardShareOut],
    summary="发布大屏",
)
async def publish_dashboard(
    dashboard_id: uuid.UUID, session: SessionDep, write: ManageDep
) -> ApiResponse[DashboardShareOut]:
    """发布大屏并换发公开令牌，支持 `Idempotency-Key` 幂等控制。

    Args: dashboard_id, session, write。
    """
    published = await write.run_once(
        endpoint=f"publish_dashboard:{dashboard_id}",
        model=DashboardShareOut,
        action=lambda: share_service.publish_dashboard(
            session, dashboard_id=dashboard_id
        ),
    )
    return ok(published, message="大屏已发布")


@router.post(
    "/{dashboard_id}:unpublish",
    response_model=ApiResponse[DashboardShareOut],
    summary="取消发布大屏",
)
async def unpublish_dashboard(
    dashboard_id: uuid.UUID, session: SessionDep, write: ManageDep
) -> ApiResponse[DashboardShareOut]:
    """取消发布大屏并使公开链接失效，支持 `Idempotency-Key` 幂等控制。

    Args: dashboard_id, session, write。
    """
    withdrawn = await write.run_once(
        endpoint=f"unpublish_dashboard:{dashboard_id}",
        model=DashboardShareOut,
        action=lambda: share_service.unpublish_dashboard(
            session, dashboard_id=dashboard_id
        ),
    )
    return ok(withdrawn, message="大屏已取消发布")

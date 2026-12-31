"""提供基于公开令牌的已发布大屏匿名读取接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import ApiResponse, ok
from platform_server.apps.dashboard.deps import get_session
from platform_server.apps.dashboard.schemas.share import (
    PublicDashboardOut,
    PublicDatasetLatestOut,
)
from platform_server.apps.dashboard.services import share_service
from platform_server.apps.dashboard.services.public_dataset import (
    read_public_dataset_latest,
)
from platform_server.container import Container
from platform_server.deps import get_container
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/public-dashboards", tags=["dashboard"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]


@router.get(
    "/{public_token}",
    response_model=ApiResponse[PublicDashboardOut],
    summary="按公开令牌读大屏",
)
async def read_public_dashboard(
    public_token: str, session: SessionDep
) -> ApiResponse[PublicDashboardOut]:
    """按公开令牌读取已发布大屏，无效或撤回时返回 404。

    Args: public_token, session。
    """
    return ok(
        await share_service.get_public_dashboard(
            session, public_token=public_token
        )
    )


@router.get(
    "/{public_token}/dataset-latest",
    response_model=ApiResponse[PublicDatasetLatestOut],
    summary="公开大屏已绑定台账列的最新值",
)
async def read_public_dashboard_dataset_latest(
    public_token: str,
    session: SessionDep,
    container: ContainerDep,
    response: Response,
) -> ApiResponse[PublicDatasetLatestOut]:
    """按公开令牌获取大屏已绑定台账列的最新值。

    Args: public_token, session, container, response。
    """
    response.headers["Cache-Control"] = "no-store"
    return ok(
        await read_public_dataset_latest(
            session,
            public_token=public_token,
            cache=container.dataset.latest_cache,
        )
    )

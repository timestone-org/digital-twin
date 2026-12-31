"""提供大屏缩略图接口；读需 `dashboard:view`，写需 `dashboard:edit`。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_VIEW,
)
from platform_server.apps.dashboard.deps import (
    get_session,
    require,
)
from platform_server.apps.dashboard.schemas.thumbnail import (
    ThumbnailOut,
    ThumbnailPutIn,
)
from platform_server.apps.dashboard.services import thumbnail_service
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/dashboards", tags=["dashboard"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(DASHBOARD_VIEW))]
EditCallerDep = Annotated[CallerContext, Depends(require(DASHBOARD_EDIT))]


@router.get(
    "/{dashboard_id}/thumbnail",
    response_model=ApiResponse[ThumbnailOut],
    summary="大屏缩略图",
)
async def read_thumbnail(
    dashboard_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[ThumbnailOut]:
    """获取指定大屏缩略图，不存在时返回 404。

    Args: dashboard_id, session, _viewer。
    """
    return ok(
        await thumbnail_service.get_thumbnail(
            session, dashboard_id=dashboard_id
        )
    )


@router.put(
    "/{dashboard_id}/thumbnail",
    response_model=ApiResponse[ThumbnailOut],
    summary="保存大屏缩略图",
)
async def replace_thumbnail(
    dashboard_id: uuid.UUID,
    payload: ThumbnailPutIn,
    session: SessionDep,
    _editor: EditCallerDep,
) -> ApiResponse[ThumbnailOut]:
    """替换指定大屏缩略图，超出体积上限时返回 413。

    Args: dashboard_id, payload, session, _editor。
    """
    stored = await thumbnail_service.put_thumbnail(
        session, dashboard_id=dashboard_id, payload=payload
    )
    return ok(stored, message="缩略图已保存")

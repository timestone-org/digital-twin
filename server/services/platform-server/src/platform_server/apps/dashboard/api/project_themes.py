"""提供项目自定义主题接口；读需 `dashboard:view`，写需 `dashboard:edit`。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_VIEW,
)
from platform_server.apps.dashboard.deps import (
    WriteGate,
    get_edit_gate,
    get_session,
    require,
)
from platform_server.apps.dashboard.schemas.theme import (
    ThemeCreateIn,
    ThemeOut,
    ThemeUpdateIn,
)
from platform_server.apps.dashboard.services import theme_service
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/dashboard-projects", tags=["dashboard-project"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(DASHBOARD_VIEW))]
EditCallerDep = Annotated[CallerContext, Depends(require(DASHBOARD_EDIT))]
EditGateDep = Annotated[WriteGate, Depends(get_edit_gate)]


@router.get(
    "/{project_id}/themes",
    response_model=ApiResponse[list[ThemeOut]],
    summary="项目自定义主题列表",
)
async def list_themes(
    project_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[list[ThemeOut]]:
    """列出指定项目下的全部自定义主题。

    Args: project_id, session, _viewer。
    """
    return ok(await theme_service.list_themes(session, project_id=project_id))


@router.post(
    "/{project_id}/themes",
    response_model=ApiResponse[ThemeOut],
    status_code=status.HTTP_201_CREATED,
    summary="新建项目自定义主题",
)
async def create_theme(
    project_id: uuid.UUID,
    payload: ThemeCreateIn,
    session: SessionDep,
    write: EditGateDep,
) -> ApiResponse[ThemeOut]:
    """新建项目自定义主题，支持 `Idempotency-Key` 幂等控制。

    Args: project_id, payload, session, write。
    """
    created = await write.run_once(
        endpoint=f"create_project_theme:{project_id}",
        model=ThemeOut,
        action=lambda: theme_service.create_theme(
            session, project_id=project_id, payload=payload
        ),
    )
    return ok(created, message="主题已创建")


@router.patch(
    "/{project_id}/themes/{theme_id}",
    response_model=ApiResponse[ThemeOut],
    summary="更新项目自定义主题",
)
async def update_theme(
    project_id: uuid.UUID,
    theme_id: uuid.UUID,
    payload: ThemeUpdateIn,
    session: SessionDep,
    _editor: EditCallerDep,
) -> ApiResponse[ThemeOut]:
    """局部更新指定项目自定义主题。

    Args: project_id, theme_id, payload, session, _editor。
    """
    updated = await theme_service.update_theme(
        session, project_id=project_id, theme_id=theme_id, payload=payload
    )
    return ok(updated, message="主题已更新")


@router.delete(
    "/{project_id}/themes/{theme_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除项目自定义主题",
)
async def delete_theme(
    project_id: uuid.UUID,
    theme_id: uuid.UUID,
    session: SessionDep,
    _editor: EditCallerDep,
) -> Response:
    """删除指定项目自定义主题（引用该主题的大屏回退默认配色）。

    Args: project_id, theme_id, session, _editor。
    """
    await theme_service.delete_theme(
        session, project_id=project_id, theme_id=theme_id
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)

"""提供整屏模板库接口。

读需 `dashboard:view`，增删与实例化需 `dashboard:manage`。
"""

import uuid
from collections.abc import Awaitable, Callable
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, Page, PageParams, ok, page_params
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_MANAGE,
    DASHBOARD_VIEW,
)
from platform_server.apps.dashboard.deps import (
    WriteContext,
    WriteGate,
    get_manage_context,
    get_manage_gate,
    get_session,
    require,
)
from platform_server.apps.dashboard.schemas.template import (
    TemplateCreateIn,
    TemplateInstantiateIn,
    TemplateOut,
    TemplateSummaryOut,
)
from platform_server.apps.dashboard.schemas.transfer import DashboardImportOut
from platform_server.apps.dashboard.services import template_service
from platform_server.settings import API_PREFIX

TEMPLATES_URL = f"{API_PREFIX}/dashboard-templates"  # 模板路由前缀

router = APIRouter(prefix=TEMPLATES_URL, tags=["dashboard"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
PageDep = Annotated[PageParams, Depends(page_params)]
ViewDep = Annotated[CallerContext, Depends(require(DASHBOARD_VIEW))]
ManageCallerDep = Annotated[CallerContext, Depends(require(DASHBOARD_MANAGE))]
ManageGateDep = Annotated[WriteGate, Depends(get_manage_gate)]
ManageDep = Annotated[WriteContext, Depends(get_manage_context)]


def create_action(
    session: AsyncSession, payload: TemplateCreateIn
) -> Callable[[], Awaitable[TemplateOut]]:
    """构造另存模板的延迟执行动作。

    Args: session, payload。
    """
    return lambda: template_service.create_template(session, payload=payload)


def instantiate_action(
    session: AsyncSession,
    write: WriteContext,
    template_id: uuid.UUID,
    payload: TemplateInstantiateIn,
) -> Callable[[], Awaitable[DashboardImportOut]]:
    """构造模板实例化的延迟执行动作。

    Args: session, write, template_id, payload。
    """
    return lambda: template_service.instantiate_template(
        session,
        template_id=template_id,
        payload=payload,
        context=write.validation,
    )


@router.get(
    "",
    response_model=ApiResponse[Page[TemplateSummaryOut]],
    summary="模板列表",
)
async def list_templates(
    session: SessionDep,
    page: PageDep,
    _viewer: ViewDep,
    category: str | None = None,
) -> ApiResponse[Page[TemplateSummaryOut]]:
    """分页列出模板摘要，可按分类过滤。

    Args: session, page, _viewer, category。
    """
    return ok(
        await template_service.list_templates(
            session, category=category, page=page
        )
    )


@router.post(
    "",
    response_model=ApiResponse[TemplateOut],
    status_code=status.HTTP_201_CREATED,
    summary="另存为模板",
)
async def create_template(
    payload: TemplateCreateIn,
    session: SessionDep,
    response: Response,
    write: ManageGateDep,
) -> ApiResponse[TemplateOut]:
    """将指定大屏另存为模板，支持 `Idempotency-Key` 幂等控制。

    Args: payload, session, response, write。
    """
    created = await write.run_once(
        endpoint="create_dashboard_template",
        model=TemplateOut,
        action=create_action(session, payload),
    )
    response.headers["Location"] = f"{TEMPLATES_URL}/{created.id}"
    return ok(created, message="模板已创建")


@router.get(
    "/{template_id}",
    response_model=ApiResponse[TemplateOut],
    summary="模板详情",
)
async def read_template(
    template_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[TemplateOut]:
    """获取指定模板的完整详情。

    Args: template_id, session, _viewer。
    """
    return ok(
        await template_service.get_template(session, template_id=template_id)
    )


@router.delete(
    "/{template_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除模板",
)
async def delete_template(
    template_id: uuid.UUID, session: SessionDep, _manager: ManageCallerDep
) -> Response:
    """删除指定模板（不影响已实例化的大屏）。

    Args: template_id, session, _manager。
    """
    await template_service.delete_template(session, template_id=template_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{template_id}:instantiate",
    response_model=ApiResponse[DashboardImportOut],
    status_code=status.HTTP_201_CREATED,
    summary="从模板实例化大屏",
)
async def instantiate_template(
    template_id: uuid.UUID,
    payload: TemplateInstantiateIn,
    session: SessionDep,
    response: Response,
    write: ManageDep,
) -> ApiResponse[DashboardImportOut]:
    """按模板在目标项目下创建新大屏，支持 `Idempotency-Key` 幂等控制。

    Args: template_id, payload, session, response, write。
    """
    created = await write.run_once(
        endpoint=f"instantiate_dashboard_template:{template_id}",
        model=DashboardImportOut,
        action=instantiate_action(session, write, template_id, payload),
    )
    response.headers["Location"] = f"{API_PREFIX}/dashboards/{created.id}"
    return ok(created, message="模板已实例化")

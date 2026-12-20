"""报告生成记录、最新报告只读摘要、在线预览与受独立权限保护的下载。"""

import uuid
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.objectstore import ObjectStore
from lib.web import ApiResponse, CursorPage, CursorParams, cursor_params, ok
from platform_server.apps.report.catalog import REPORT_RENDER, REPORT_VIEW
from platform_server.apps.report.deps import render_context
from platform_server.apps.report.schemas.jobs import (
    LatestRenderOut,
    RenderCreateIn,
    RenderDetailOut,
    RenderOut,
    ReportRuntimeOut,
)
from platform_server.apps.report.services import (
    connection_service,
    render_service,
)
from platform_server.apps.report.services.render_service import RenderContext
from platform_server.apps.runtime_params.services import param_service
from platform_server.container import Container
from platform_server.deps import (
    get_container,
    get_object_store,
    get_session,
    require,
)
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/report-renders", tags=["report-render"]
)
SessionDep = Annotated[AsyncSession, Depends(get_session)]
PageDep = Annotated[CursorParams, Depends(cursor_params)]
ViewDep = Annotated[CallerContext, Depends(require(REPORT_VIEW))]
RenderDep = Annotated[RenderContext, Depends(render_context)]
DownloadDep = Annotated[CallerContext, Depends(require(REPORT_RENDER))]
StoreDep = Annotated[ObjectStore, Depends(get_object_store)]
ContainerDep = Annotated[Container, Depends(get_container)]


@router.get("", response_model=ApiResponse[CursorPage[RenderOut]])
async def list_renders(
    session: SessionDep,
    page: PageDep,
    _viewer: ViewDep,
    template_id: uuid.UUID | None = None,
) -> ApiResponse[CursorPage[RenderOut]]:
    """分页查询报告生成记录。

    Args: session, page, _viewer, template_id。
    """
    return ok(await render_service.list_renders(session, template_id, page))


@router.post("", status_code=202, response_model=ApiResponse[RenderOut])
async def start_render(
    payload: RenderCreateIn, session: SessionDep, context: RenderDep
) -> ApiResponse[RenderOut]:
    """发起一次报告生成任务。Args: payload, session, context。"""
    return ok(await render_service.start_render(session, payload, context))


@router.get("/latest", response_model=ApiResponse[LatestRenderOut])
async def read_latest_render(
    session: SessionDep,
    _viewer: ViewDep,
    template_code: Annotated[str | None, Query(max_length=64)] = None,
    template_id: uuid.UUID | None = None,
    order_by: Literal["period", "created_at"] = "period",
) -> ApiResponse[LatestRenderOut]:
    """读取最新成功报告摘要。

    Args: session, _viewer, template_code, template_id, order_by。
    """
    return ok(
        await render_service.latest_render(
            session,
            template_code=template_code,
            template_id=template_id,
            order_by=order_by,
        )
    )


@router.get("/runtime/settings", response_model=ApiResponse[ReportRuntimeOut])
async def runtime(
    container: ContainerDep, _viewer: ViewDep, session: SessionDep
) -> ApiResponse[ReportRuntimeOut]:
    """查询报告运行时配置与可用连接摘要。

    Args: container, _viewer, session。
    """
    return ok(
        ReportRuntimeOut(
            is_schedule_enabled=await param_service.report_enabled(
                session, container.settings.report_schedule_enabled
            ),
            timezone=container.settings.dataset_bucket_timezone,
            api_connections=await connection_service.list_runtime_summaries(
                session, container.settings
            ),
        )
    )


@router.get("/{render_id}", response_model=ApiResponse[RenderDetailOut])
async def read_render(
    render_id: uuid.UUID, session: SessionDep, viewer: ViewDep
) -> ApiResponse[RenderDetailOut]:
    """查询单条报告生成记录详情。Args: render_id, session, viewer。"""
    return ok(await render_service.read_render(session, render_id, viewer))


@router.get("/{render_id}/preview-file", response_class=Response)
async def preview_file(
    render_id: uuid.UUID,
    session: SessionDep,
    store: StoreDep,
    _viewer: ViewDep,
) -> Response:
    """只读返回已成功报告原件字节流供在线预览。

    Args: render_id, session, store, _viewer。
    """
    found = await render_service.preview_file(session, render_id, store)
    return Response(
        content=found.payload,
        media_type=render_service.CONTENT_TYPE,
        headers={
            "Content-Disposition": _disposition(
                render_id, found.filename, is_inline=True
            ),
            "Cache-Control": "private, max-age=60",
        },
    )


@router.get("/{render_id}/files", response_class=Response)
async def download(
    render_id: uuid.UUID,
    session: SessionDep,
    store: StoreDep,
    caller: DownloadDep,
) -> Response:
    """下载已生成的报告原件字节流。

    Args: render_id, session, store, caller。
    """
    found = await render_service.download(
        session, render_id, store, str(caller.user_id)
    )
    return Response(
        content=found.payload,
        media_type=render_service.CONTENT_TYPE,
        headers={
            "Content-Disposition": _disposition(render_id, found.filename)
        },
    )


def _disposition(
    render_id: uuid.UUID, filename: str, *, is_inline: bool = False
) -> str:
    """构造兼顾兼容性的文件响应 Content-Disposition 头。

    Args: render_id, filename, is_inline。
    """
    fallback = f"report-{render_id}.docx"
    kind = "inline" if is_inline else "attachment"
    return (
        f'{kind}; filename="{fallback}"; '
        f"filename*=UTF-8''{quote(filename, safe='')}"
    )

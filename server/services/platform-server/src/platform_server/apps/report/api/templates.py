"""模板管理、校验与试算 HTTP 面。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, Page, PageParams, ok, page_params
from platform_server.apps.collect.services import SourceStateSource
from platform_server.apps.report.catalog import REPORT_MANAGE, REPORT_VIEW
from platform_server.apps.report.deps import manage_write_gate
from platform_server.apps.report.schemas.preview import (
    PreviewIn,
    PreviewOut,
    ValidationOut,
)
from platform_server.apps.report.schemas.template import (
    ReportTemplateCreateIn,
    ReportTemplateOut,
    ReportTemplateSummaryOut,
    TemplateBody,
    TemplateUpdateIn,
)
from platform_server.apps.report.services import (
    connection_service,
    template_service,
)
from platform_server.apps.report.services.collect_source import CollectPorts
from platform_server.apps.report.services.document import validate_template
from platform_server.apps.report.services.template_preview import (
    preview_template as run_preview,
)
from platform_server.container import Container
from platform_server.deps import WriteGate, get_container, get_session, require
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/report-templates", tags=["report-template"]
)
SessionDep = Annotated[AsyncSession, Depends(get_session)]
PageDep = Annotated[PageParams, Depends(page_params)]
ViewDep = Annotated[CallerContext, Depends(require(REPORT_VIEW))]
ManageCallerDep = Annotated[CallerContext, Depends(require(REPORT_MANAGE))]
ManageWriteDep = Annotated[WriteGate, Depends(manage_write_gate)]
ContainerDep = Annotated[Container, Depends(get_container)]


@router.get("", response_model=ApiResponse[Page[ReportTemplateSummaryOut]])
async def list_templates(
    session: SessionDep,
    page: PageDep,
    _viewer: ViewDep,
    q: Annotated[str, Query(max_length=200)] = "",
) -> ApiResponse[Page[ReportTemplateSummaryOut]]:
    """分页查询报告模板摘要列表。Args: session, page, _viewer, q。"""
    return ok(await template_service.list_templates(session, page, q))


@router.post("", status_code=201, response_model=ApiResponse[ReportTemplateOut])
async def create_template(
    payload: ReportTemplateCreateIn,
    session: SessionDep,
    gate: ManageWriteDep,
    response: Response,
) -> ApiResponse[ReportTemplateOut]:
    """新建报告模板。Args: payload, session, gate, response。"""
    result = await gate.run_once(
        endpoint="report-templates:create",
        model=ReportTemplateOut,
        action=lambda: template_service.create_template(
            session, payload, str(gate.caller.user_id)
        ),
    )
    response.headers["Location"] = f"{API_PREFIX}/report-templates/{result.id}"
    return ok(result)


@router.get("/{template_id}", response_model=ApiResponse[ReportTemplateOut])
async def read_template(
    template_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[ReportTemplateOut]:
    """读取单个报告模板详情。Args: template_id, session, _viewer。"""
    return ok(await template_service.read_template(session, template_id))


@router.put("/{template_id}", response_model=ApiResponse[ReportTemplateOut])
async def update_template(
    template_id: uuid.UUID,
    payload: TemplateUpdateIn,
    session: SessionDep,
    caller: ManageCallerDep,
) -> ApiResponse[ReportTemplateOut]:
    """更新报告模板配置。Args: template_id, payload, session, caller。"""
    return ok(
        await template_service.update_template(
            session, template_id, payload, str(caller.user_id)
        )
    )


@router.delete("/{template_id}", status_code=204)
async def delete_template(
    template_id: uuid.UUID, session: SessionDep, caller: ManageCallerDep
) -> Response:
    """删除报告模板。Args: template_id, session, caller。"""
    await template_service.delete_template(
        session, template_id, str(caller.user_id)
    )
    return Response(status_code=204)


@router.post(":validate", response_model=ApiResponse[ValidationOut])
async def validate(
    payload: TemplateBody, _caller: ManageCallerDep
) -> ApiResponse[ValidationOut]:
    """校验报告模板定义合法性。Args: payload, _caller。"""
    return ok(validate_template(payload))


@router.post("/{template_id}:preview", response_model=ApiResponse[PreviewOut])
async def preview_template(
    template_id: uuid.UUID,
    payload: PreviewIn,
    session: SessionDep,
    _caller: ManageCallerDep,
    container: ContainerDep,
) -> ApiResponse[PreviewOut]:
    """试算并返回报告模板预览结果。

    Args: template_id, payload, session, _caller, container。
    """
    ports = CollectPorts(
        snapshots=container.snapshots,
        history=container.history,
        states=SourceStateSource(history=container.history),
    )
    return ok(
        await run_preview(
            session,
            template_id,
            payload,
            container.settings.dataset_bucket_timezone,
            collect_ports=ports,
            load_connections=lambda active: (
                connection_service.resolve_runtime_connections(
                    active, container.settings, container.credential_cipher
                )
            ),
        )
    )

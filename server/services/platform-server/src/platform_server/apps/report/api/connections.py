"""第三方 HTTP/HTTPS 报告连接在线管理与接口测试探测端点。"""

import uuid
from dataclasses import replace
from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.report.catalog import REPORT_MANAGE, REPORT_VIEW
from platform_server.apps.report.deps import ReportManageGate, manage_gate
from platform_server.apps.report.schemas.api_source import (
    ReportApiConnectionCreateIn,
    ReportApiConnectionItemOut,
    ReportApiConnectionUpdateIn,
    ReportApiProbeIn,
    ReportApiProbeOut,
)
from platform_server.apps.report.services import connection_service
from platform_server.container import Container
from platform_server.deps import get_container, get_session, require
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=API_PREFIX, tags=["report-api-connection"])
SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]
ViewDep = Annotated[CallerContext, Depends(require(REPORT_VIEW))]
ManageDep = Annotated[ReportManageGate, Depends(manage_gate)]


@router.get(
    "/report-api-connections",
    response_model=ApiResponse[list[ReportApiConnectionItemOut]],
)
async def list_api_connections(
    session: SessionDep, container: ContainerDep, _viewer: ViewDep
) -> ApiResponse[list[ReportApiConnectionItemOut]]:
    """列出部署级与在线管理的全部连接。Args: session, container, _viewer。"""
    return ok(
        await connection_service.list_connections(session, container.settings)
    )


@router.post(
    "/report-api-connections",
    status_code=201,
    response_model=ApiResponse[ReportApiConnectionItemOut],
)
async def create_api_connection(
    payload: ReportApiConnectionCreateIn,
    session: SessionDep,
    container: ContainerDep,
    gate: ManageDep,
    response: Response,
) -> ApiResponse[ReportApiConnectionItemOut]:
    """新建在线 HTTP/HTTPS 连接。

    Args: payload, session, container, gate, response。
    """
    created = await replace(gate, receipt_session=session).run_once(
        endpoint="report-api-connections:create",
        model=ReportApiConnectionItemOut,
        action=lambda: connection_service.create_connection(
            session,
            payload,
            actor=str(gate.caller.user_id),
            settings=container.settings,
            cipher=container.credential_cipher,
        ),
    )
    response.headers["Location"] = (
        f"{API_PREFIX}/report-api-connections/{created.id}"
    )
    return ok(created)


@router.patch(
    "/report-api-connections/{connection_id}",
    response_model=ApiResponse[ReportApiConnectionItemOut],
)
async def update_api_connection(
    connection_id: uuid.UUID,
    payload: ReportApiConnectionUpdateIn,
    session: SessionDep,
    container: ContainerDep,
    gate: ManageDep,
) -> ApiResponse[ReportApiConnectionItemOut]:
    """按乐观版本更新连接配置。

    Args: connection_id, payload, session, container, gate。
    """
    return ok(
        await connection_service.update_connection(
            session,
            connection_id,
            payload,
            actor=str(gate.caller.user_id),
            settings=container.settings,
            cipher=container.credential_cipher,
        )
    )


@router.delete("/report-api-connections/{connection_id}", status_code=204)
async def delete_api_connection(
    connection_id: uuid.UUID,
    session: SessionDep,
    gate: ManageDep,
) -> Response:
    """删除在线管理的连接。Args: connection_id, session, gate。"""
    await connection_service.delete_connection(
        session, connection_id, actor=str(gate.caller.user_id)
    )
    return Response(status_code=204)


@router.post(
    "/report-api-sources:probe",
    response_model=ApiResponse[ReportApiProbeOut],
)
async def probe_api_source(
    payload: ReportApiProbeIn,
    session: SessionDep,
    container: ContainerDep,
    _caller: Annotated[CallerContext, Depends(require(REPORT_MANAGE))],
) -> ApiResponse[ReportApiProbeOut]:
    """配置期测试接口并自动识别字段。

    Args: payload, session, container, _caller。
    """
    return ok(
        await connection_service.probe_connection_source(
            session,
            payload,
            settings=container.settings,
            cipher=container.credential_cipher,
        )
    )

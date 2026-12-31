"""提供 2D 内部图元对齐、可复用样式管理（DT-09）与端口管道布线（DT-10）路由。"""

import uuid
from collections.abc import Awaitable
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import ApiResponse, ok
from platform_server.apps.dashboard.deps import (
    WriteGate,
    get_edit_gate,
    get_session,
)
from platform_server.apps.dashboard.schemas.twin2d_authoring import (
    Twin2dAlignIn,
    Twin2dAlignOut,
    Twin2dPipeIn,
    Twin2dPipeOut,
    Twin2dStyleManageIn,
    Twin2dStyleManageOut,
)
from platform_server.apps.dashboard.services import (
    twin2d_layout_service,
    twin2d_pipe_service,
    twin2d_style_service,
)
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/dashboards", tags=["dashboard"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
EditGateDep = Annotated[WriteGate, Depends(get_edit_gate)]


@router.post(
    "/{dashboard_id}:twin2d-align",
    response_model=ApiResponse[Twin2dAlignOut],
    summary="2D 设备内部图元按分组自动对齐",
)
async def align_dashboard_twin2d_prims(
    dashboard_id: uuid.UUID,
    payload: Twin2dAlignIn,
    session: SessionDep,
    write: EditGateDep,
) -> ApiResponse[Twin2dAlignOut]:
    """按显式分组与容差自动对齐 2D 样式或单台设备覆盖的内部图元。

    Args: dashboard_id, payload, session, write。
    """

    def run_align() -> Awaitable[Twin2dAlignOut]:
        """执行 2D 内部图元对齐业务调用。"""
        return twin2d_layout_service.align_twin2d_prims(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            caller_id=write.caller.user_id,
        )

    if payload.is_dry_run:
        return ok(await run_align())
    aligned = await write.run_once(
        endpoint=f"align_twin2d_prims:{dashboard_id}",
        model=Twin2dAlignOut,
        action=run_align,
    )
    return ok(aligned, message="2D 内部图元对齐已提交")


@router.post(
    "/{dashboard_id}:twin2d-styles",
    response_model=ApiResponse[Twin2dStyleManageOut],
    summary="2D 可复用样式复制、导出与冲突感知导入",
)
async def manage_dashboard_twin2d_styles(
    dashboard_id: uuid.UUID,
    payload: Twin2dStyleManageIn,
    session: SessionDep,
    write: EditGateDep,
) -> ApiResponse[Twin2dStyleManageOut]:
    """管理 2D 样式的复制、导出与带冲突策略的导入，支持单机样式隔离。

    Args: dashboard_id, payload, session, write。
    """

    def run_styles() -> Awaitable[Twin2dStyleManageOut]:
        """执行 2D 样式管理业务调用。"""
        return twin2d_style_service.manage_twin2d_styles(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            caller_id=write.caller.user_id,
        )

    if payload.action == "export" or payload.is_dry_run:
        return ok(await run_styles())
    managed = await write.run_once(
        endpoint=f"manage_twin2d_styles:{dashboard_id}",
        model=Twin2dStyleManageOut,
        action=run_styles,
    )
    return ok(managed, message="2D 样式变更已提交")


@router.post(
    "/{dashboard_id}:twin2d-pipes",
    response_model=ApiResponse[Twin2dPipeOut],
    summary="2D 端口管道连接、避障自动布线与诊断",
)
async def manage_dashboard_twin2d_pipes(
    dashboard_id: uuid.UUID,
    payload: Twin2dPipeIn,
    session: SessionDep,
    write: EditGateDep,
) -> ApiResponse[Twin2dPipeOut]:
    """按端口创建、修改、自动避障重布线或诊断 2D 管道，保留流向、绑定与固定点。

    Args: dashboard_id, payload, session, write。
    """

    def run_pipes() -> Awaitable[Twin2dPipeOut]:
        """执行 2D 管道布线业务调用。"""
        return twin2d_pipe_service.manage_twin2d_pipes(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            caller_id=write.caller.user_id,
        )

    if payload.action == "inspect" or payload.is_dry_run:
        return ok(await run_pipes())
    routed = await write.run_once(
        endpoint=f"manage_twin2d_pipes:{dashboard_id}",
        model=Twin2dPipeOut,
        action=run_pipes,
    )
    return ok(routed, message="2D 管道布线已提交")

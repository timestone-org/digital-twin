"""提供版本化批量节点配置修改、回执查询与大屏结构大纲接口。"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_VIEW,
)
from platform_server.apps.dashboard.crud.outline import read_outline
from platform_server.apps.dashboard.deps import (
    get_session,
    get_validation_context,
    require,
)
from platform_server.apps.dashboard.schemas.node_edits import (
    EditBatch,
    EditReceiptOut,
)
from platform_server.apps.dashboard.schemas.outline import DashboardOutline
from platform_server.apps.dashboard.services.node_edits import (
    EditIdentity,
    apply_edits,
    read_receipt,
)
from platform_server.apps.dashboard.services.validation import ValidationContext
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/dashboards", tags=["dashboard"])
SessionDep = Annotated[AsyncSession, Depends(get_session)]
EditDep = Annotated[CallerContext, Depends(require(DASHBOARD_EDIT))]
ContextDep = Annotated[ValidationContext, Depends(get_validation_context)]
ViewDep = Annotated[CallerContext, Depends(require(DASHBOARD_VIEW))]


def edit_identity(
    dashboard_id: UUID,
    caller: EditDep,
    command: Annotated[UUID, Header(alias="Idempotency-Key")],
) -> EditIdentity:
    """构建当前调用者的局部编辑幂等身份。

    Args: dashboard_id, caller, command。
    """
    return EditIdentity(dashboard_id, caller.user_id, command)


@router.post(
    "/{dashboard_id}:apply-node-edits",
    summary="按版本批量修改指定节点的配置和布局",
)
async def apply_node_edits(
    payload: EditBatch,
    session: SessionDep,
    identity: Annotated[EditIdentity, Depends(edit_identity)],
    context: ContextDep,
) -> ApiResponse[EditReceiptOut]:
    """按版本批量修改指定节点的配置与布局，支持幂等重放。

    Args: payload, session, identity, context。
    """
    return ok(await apply_edits(session, identity, payload, context.catalog))


@router.get(
    "/{dashboard_id}/edit-receipts/{command_id}",
    summary="核对本账号已提交的局部编辑回执",
)
async def read_edit_receipt(
    dashboard_id: UUID, command_id: UUID, session: SessionDep, caller: ViewDep
) -> ApiResponse[EditReceiptOut]:
    """查询本账号指定大屏与幂等键对应的已提交编辑回执。

    Args: dashboard_id, command_id, session, caller。
    """
    return ok(
        await read_receipt(
            session, EditIdentity(dashboard_id, caller.user_id, command_id)
        )
    )


@router.get(
    "/{dashboard_id}/node-outlines",
    summary="大屏结构、版本与节点定位信息（省略配置载荷）",
)
async def read_node_outline(
    dashboard_id: UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[DashboardOutline]:
    """获取大屏结构、版本与节点定位大纲（不含配置载荷）。

    Args: dashboard_id, session, _viewer。
    """
    return ok(await read_outline(session, dashboard_id))

"""版本化批量配置修改和调用者自己的回执查询。"""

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
    """支持 set_config 顶层合并与 patch_config 嵌套修补。

    使用 UUID 幂等键，原参数重发返回首次事务回执。
    """
    return ok(await apply_edits(session, identity, payload, context.catalog))


@router.get(
    "/{dashboard_id}/edit-receipts/{command_id}",
    summary="核对本账号已提交的局部编辑回执",
)
async def read_edit_receipt(
    dashboard_id: UUID, command_id: UUID, session: SessionDep, caller: ViewDep
) -> ApiResponse[EditReceiptOut]:
    """丢包后按原大屏和 UUID 键查询，404 表示暂未查到已提交回执。"""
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
    return ok(await read_outline(session, dashboard_id))

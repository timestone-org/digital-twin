"""提供画布节点与采集点位绑定接口（docs/DASHBOARD_DESIGN.md §1）。"""

import uuid
from collections.abc import Awaitable, Callable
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
    WriteContext,
    get_edit_context,
    get_session,
    get_validation_context,
    require,
)
from platform_server.apps.dashboard.schemas import (
    BindingCreateIn,
    BindingOut,
    BindingUpdateIn,
)
from platform_server.apps.dashboard.services import (
    ValidationContext,
    binding_service,
)
from platform_server.settings import API_PREFIX

router = APIRouter(tags=["dashboard-binding"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(DASHBOARD_VIEW))]
EditCallerDep = Annotated[CallerContext, Depends(require(DASHBOARD_EDIT))]
EditDep = Annotated[WriteContext, Depends(get_edit_context)]
ContextDep = Annotated[ValidationContext, Depends(get_validation_context)]


def _create_action(
    session: AsyncSession,
    node_id: uuid.UUID,
    payload: BindingCreateIn,
    context: ValidationContext,
) -> Callable[[], Awaitable[BindingOut]]:
    """构造创建画布节点绑定的延迟执行动作。

    Args: session, node_id, payload, context。
    """
    return lambda: binding_service.create_binding(
        session, node_id=node_id, payload=payload, context=context
    )


@router.post(
    f"{API_PREFIX}/dashboard-nodes/{{node_id}}/bindings",
    response_model=ApiResponse[BindingOut],
    status_code=status.HTTP_201_CREATED,
    summary="新增绑定",
)
async def create_binding(
    node_id: uuid.UUID,
    payload: BindingCreateIn,
    session: SessionDep,
    response: Response,
    write: EditDep,
) -> ApiResponse[BindingOut]:
    """创建节点绑定，支持 `Idempotency-Key` 幂等控制。

    Args: node_id, payload, session, response, write。
    """
    created = await write.run_once(
        endpoint=f"create_dashboard_binding:{node_id}",
        model=BindingOut,
        action=_create_action(session, node_id, payload, write.validation),
    )
    response.headers["Location"] = (
        f"{API_PREFIX}/dashboard-bindings/{created.id}"
    )
    return ok(created, message="绑定已创建")


@router.get(
    f"{API_PREFIX}/dashboard-bindings",
    response_model=ApiResponse[list[BindingOut]],
    summary="绑定列表",
)
async def list_bindings(
    node_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[list[BindingOut]]:
    """列出指定节点的全部绑定关系（不分页）。

    Args: node_id, session, _viewer。
    """
    return ok(await binding_service.list_bindings(session, node_id=node_id))


@router.patch(
    f"{API_PREFIX}/dashboard-bindings/{{binding_id}}",
    response_model=ApiResponse[BindingOut],
    summary="更新绑定",
)
async def update_binding(
    binding_id: uuid.UUID,
    payload: BindingUpdateIn,
    session: SessionDep,
    context: ContextDep,
    _editor: EditCallerDep,
) -> ApiResponse[BindingOut]:
    """更新指定绑定关系的配置（不支持更换槽位）。

    Args: binding_id, payload, session, context, _editor。
    """
    updated = await binding_service.update_binding(
        session,
        binding_id=binding_id,
        payload=payload,
        context=context,
    )
    return ok(updated, message="绑定已更新")


@router.delete(
    f"{API_PREFIX}/dashboard-bindings/{{binding_id}}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除绑定",
)
async def delete_binding(
    binding_id: uuid.UUID,
    session: SessionDep,
    context: ContextDep,
    _editor: EditCallerDep,
) -> Response:
    """删除指定的节点绑定关系。

    Args: binding_id, session, context, _editor。
    """
    await binding_service.delete_binding(
        session, binding_id=binding_id, context=context
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)

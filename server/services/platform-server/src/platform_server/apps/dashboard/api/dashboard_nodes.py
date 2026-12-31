"""提供大屏画布节点的增删改查接口。"""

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
    NodeCreateIn,
    NodeOut,
    NodeUpdateIn,
)
from platform_server.apps.dashboard.services import (
    ValidationContext,
    node_service,
)
from platform_server.settings import API_PREFIX

router = APIRouter(tags=["dashboard-node"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(DASHBOARD_VIEW))]
EditCallerDep = Annotated[CallerContext, Depends(require(DASHBOARD_EDIT))]
EditDep = Annotated[WriteContext, Depends(get_edit_context)]
ContextDep = Annotated[ValidationContext, Depends(get_validation_context)]


def _create_action(
    session: AsyncSession,
    dashboard_id: uuid.UUID,
    payload: NodeCreateIn,
    context: ValidationContext,
) -> Callable[[], Awaitable[NodeOut]]:
    """构造创建画布节点的延迟执行动作。

    Args: session, dashboard_id, payload, context。
    """
    return lambda: node_service.create_node(
        session, dashboard_id=dashboard_id, payload=payload, context=context
    )


@router.post(
    f"{API_PREFIX}/dashboards/{{dashboard_id}}/nodes",
    response_model=ApiResponse[NodeOut],
    status_code=status.HTTP_201_CREATED,
    summary="新增节点",
)
async def create_node(
    dashboard_id: uuid.UUID,
    payload: NodeCreateIn,
    session: SessionDep,
    response: Response,
    write: EditDep,
) -> ApiResponse[NodeOut]:
    """创建画布节点，支持 `Idempotency-Key` 幂等控制。

    Args: dashboard_id, payload, session, response, write。
    """
    created = await write.run_once(
        endpoint=f"create_dashboard_node:{dashboard_id}",
        model=NodeOut,
        action=_create_action(session, dashboard_id, payload, write.validation),
    )
    response.headers["Location"] = f"{API_PREFIX}/dashboard-nodes/{created.id}"
    return ok(created, message="节点已创建")


@router.get(
    f"{API_PREFIX}/dashboard-nodes",
    response_model=ApiResponse[list[NodeOut]],
    summary="节点列表",
)
async def list_nodes(
    dashboard_id: uuid.UUID,
    session: SessionDep,
    _viewer: ViewDep,
    module_type: str | None = None,
    client_key: str | None = None,
) -> ApiResponse[list[NodeOut]]:
    """列出指定大屏下的节点，可按模块类型或客户端键过滤。

    Args: dashboard_id, session, _viewer, module_type, client_key。
    """
    return ok(
        await node_service.list_nodes(
            session,
            dashboard_id=dashboard_id,
            module_type=module_type,
            client_key=client_key,
        )
    )


@router.get(
    f"{API_PREFIX}/dashboard-nodes/{{node_id}}",
    response_model=ApiResponse[NodeOut],
    summary="节点详情",
)
async def read_node(
    node_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[NodeOut]:
    """获取指定画布节点及其绑定详情。

    Args: node_id, session, _viewer。
    """
    return ok(await node_service.get_node(session, node_id))


@router.patch(
    f"{API_PREFIX}/dashboard-nodes/{{node_id}}",
    response_model=ApiResponse[NodeOut],
    summary="更新节点",
)
async def update_node(
    node_id: uuid.UUID,
    payload: NodeUpdateIn,
    session: SessionDep,
    context: ContextDep,
    _editor: EditCallerDep,
) -> ApiResponse[NodeOut]:
    """更新指定画布节点的属性或配置，保持节点标识不变。

    Args: node_id, payload, session, context, _editor。
    """
    updated = await node_service.update_node(
        session, node_id=node_id, payload=payload, context=context
    )
    return ok(updated, message="节点已更新")


@router.delete(
    f"{API_PREFIX}/dashboard-nodes/{{node_id}}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除节点",
)
async def delete_node(
    node_id: uuid.UUID, session: SessionDep, _editor: EditCallerDep
) -> Response:
    """删除指定画布节点及其子树。

    Args: node_id, session, _editor。
    """
    await node_service.delete_node(session, node_id=node_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)

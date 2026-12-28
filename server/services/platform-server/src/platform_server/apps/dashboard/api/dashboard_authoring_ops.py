"""提供画布直接排版（DT-07）、节点克隆与配置行安全增删（DT-08）HTTP 路由。"""

import uuid
from collections.abc import Awaitable, Callable
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import ApiResponse, ok
from platform_server.apps.dashboard.deps import (
    WriteGate,
    get_container,
    get_edit_gate,
    get_session,
)
from platform_server.apps.dashboard.schemas.authoring_ops import (
    ArrangeNodesIn,
    ArrangeNodesOut,
    CloneNodesIn,
    CloneNodesOut,
    MutateConfigRowsIn,
    MutateConfigRowsOut,
)
from platform_server.apps.dashboard.services import (
    arrange_service,
    config_row_service,
    node_clone_service,
)
from platform_server.container import Container
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/dashboards", tags=["dashboard"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]
EditGateDep = Annotated[WriteGate, Depends(get_edit_gate)]


@router.post(
    "/{dashboard_id}:arrange-nodes",
    response_model=ApiResponse[ArrangeNodesOut],
    summary="大屏画布同层排版操作",
)
async def arrange_dashboard_nodes(
    dashboard_id: uuid.UUID,
    payload: ArrangeNodesIn,
    session: SessionDep,
    write: EditGateDep,
) -> ApiResponse[ArrangeNodesOut]:
    """对同父画布节点执行对齐、分布、等尺寸、整理或层序调整，支持预演与幂等提交。

    Args: dashboard_id, payload, session, write。
    """
    if payload.is_dry_run:
        return ok(
            await arrange_service.arrange_nodes(
                session,
                dashboard_id=dashboard_id,
                payload=payload,
                caller_id=write.caller.user_id,
            )
        )
    arranged = await write.run_once(
        endpoint=f"arrange_dashboard_nodes:{dashboard_id}",
        model=ArrangeNodesOut,
        action=lambda: arrange_service.arrange_nodes(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            caller_id=write.caller.user_id,
        ),
    )
    return ok(arranged, message="画布排版已提交")


def _clone_action(
    session: AsyncSession,
    dashboard_id: uuid.UUID,
    payload: CloneNodesIn,
    container: Container,
    write: WriteGate,
) -> Callable[[], Awaitable[CloneNodesOut]]:
    """构造节点克隆延迟执行动作。

    Args: session, dashboard_id, payload, container, write。
    """
    return lambda: node_clone_service.clone_nodes(
        session,
        dashboard_id=dashboard_id,
        payload=payload,
        catalog=container.module_catalog,
        caller_id=write.caller.user_id,
    )


def _mutate_action(
    session: AsyncSession,
    dashboard_id: uuid.UUID,
    payload: MutateConfigRowsIn,
    container: Container,
    write: WriteGate,
) -> Callable[[], Awaitable[MutateConfigRowsOut]]:
    """构造配置行变更延迟执行动作。

    Args: session, dashboard_id, payload, container, write。
    """
    return lambda: config_row_service.mutate_config_rows(
        session,
        dashboard_id=dashboard_id,
        payload=payload,
        catalog=container.module_catalog,
        caller_id=write.caller.user_id,
    )


@router.post(
    "/{dashboard_id}:clone-nodes",
    response_model=ApiResponse[CloneNodesOut],
    summary="复制节点样式、含绑定模块或容器子树",
)
async def clone_dashboard_nodes(
    dashboard_id: uuid.UUID,
    payload: CloneNodesIn,
    session: SessionDep,
    container: ContainerDep,
    write: EditGateDep,
) -> ApiResponse[CloneNodesOut]:
    """复制样式、含绑定节点或容器子树并自动重定向内部联动引用。

    Args: dashboard_id, payload, session, container, write。
    """
    action = _clone_action(session, dashboard_id, payload, container, write)
    if payload.is_dry_run:
        return ok(await action())
    cloned = await write.run_once(
        endpoint=f"clone_dashboard_nodes:{dashboard_id}",
        model=CloneNodesOut,
        action=action,
    )
    return ok(cloned, message="节点复制已提交")


@router.post(
    "/{dashboard_id}:mutate-config-rows",
    response_model=ApiResponse[MutateConfigRowsOut],
    summary="安全增删节点数组配置行",
)
async def mutate_dashboard_config_rows(
    dashboard_id: uuid.UUID,
    payload: MutateConfigRowsIn,
    session: SessionDep,
    container: ContainerDep,
    write: EditGateDep,
) -> ApiResponse[MutateConfigRowsOut]:
    """安全新增或删除节点数组配置行，先提示绑定影响并在确认后同步重排绑定。

    Args: dashboard_id, payload, session, container, write。
    """
    action = _mutate_action(session, dashboard_id, payload, container, write)
    if payload.is_dry_run:
        return ok(await action())
    mutated = await write.run_once(
        endpoint=f"mutate_dashboard_config_rows:{dashboard_id}",
        model=MutateConfigRowsOut,
        action=action,
    )
    return ok(mutated, message="配置行变更已提交")

"""提供 OPC UA 节点定义与值读写 HTTP 路由。"""

import uuid
from dataclasses import replace
from functools import partial
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status

from lib.auth import CallerContext
from lib.web import ApiResponse, PageParams, ok, page_params
from opcua_server.apps.instance.deps import (
    PERM_MANAGE,
    PERM_OPERATE,
    PERM_VIEW,
    get_container,
    get_idempotency_key,
    require,
)
from opcua_server.apps.instance.schemas import (
    NodeCreateIn,
    NodeMutationOut,
    NodeOut,
    NodePageOut,
    NodeUpdateIn,
    NodeValueOut,
    NodeWriteIn,
    NodeWriteOut,
)
from opcua_server.container import Container
from opcua_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/instances/{{instance_id}}/nodes", tags=["node"]
)

ContainerDep = Annotated[Container, Depends(get_container)]
PageDep = Annotated[PageParams, Depends(page_params)]
KeyDep = Annotated[str | None, Depends(get_idempotency_key)]
ViewDep = Annotated[CallerContext, Depends(require(PERM_VIEW))]
OperateDep = Annotated[CallerContext, Depends(require(PERM_OPERATE))]
ManageDep = Annotated[CallerContext, Depends(require(PERM_MANAGE))]


@router.get("", response_model=ApiResponse[NodePageOut], summary="节点列表")
async def list_nodes(
    instance_id: uuid.UUID,
    container: ContainerDep,
    page: PageDep,
    _viewer: ViewDep,
    q: str | None = None,
) -> ApiResponse[NodePageOut]:
    """分页查询实例下的节点列表。

    Args: instance_id, container, page, _viewer, q。
    """
    return ok(
        await container.nodes.list_nodes(instance_id, keyword=q, page=page)
    )


@router.post(
    "",
    response_model=ApiResponse[NodeMutationOut],
    status_code=status.HTTP_201_CREATED,
    summary="创建节点",
)
async def create_node(
    instance_id: uuid.UUID,
    payload: NodeCreateIn,
    container: ContainerDep,
    key: KeyDep,
    manager: ManageDep,
) -> ApiResponse[NodeMutationOut]:
    """创建实例节点。

    Args: instance_id, payload, container, key, manager。
    """
    created = await container.idempotency.run_once(
        endpoint=f"create_node:{instance_id}",
        key=key,
        caller=manager.user_id,
        model=NodeMutationOut,
        action=lambda: container.nodes.create_node(instance_id, payload),
    )
    return ok(created, message="节点已创建")


@router.get(
    "/{node_id}", response_model=ApiResponse[NodeOut], summary="节点详情"
)
async def get_node(
    instance_id: uuid.UUID,
    node_id: uuid.UUID,
    container: ContainerDep,
    _viewer: ViewDep,
) -> ApiResponse[NodeOut]:
    """查询单个节点定义。

    Args: instance_id, node_id, container, _viewer。
    """
    return ok(await container.nodes.get_node(instance_id, node_id))


@router.put(
    "/{node_id}",
    response_model=ApiResponse[NodeMutationOut],
    summary="修改节点",
)
async def update_node(
    instance_id: uuid.UUID,
    node_id: uuid.UUID,
    payload: NodeUpdateIn,
    container: ContainerDep,
    _manager: ManageDep,
) -> ApiResponse[NodeMutationOut]:
    """更新指定节点定义。

    Args: instance_id, node_id, payload, container, _manager。
    """
    updated = await container.nodes.update_node(instance_id, node_id, payload)
    return ok(updated, message="节点已保存")


@router.delete(
    "/{node_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除节点",
)
async def delete_node(
    instance_id: uuid.UUID,
    node_id: uuid.UUID,
    container: ContainerDep,
    _manager: ManageDep,
) -> Response:
    """删除指定节点。

    Args: instance_id, node_id, container, _manager。
    """
    await container.nodes.delete_node(instance_id, node_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/{node_id}/value",
    response_model=ApiResponse[NodeValueOut],
    summary="读节点值",
)
async def read_node_value(
    instance_id: uuid.UUID,
    node_id: uuid.UUID,
    container: ContainerDep,
    _viewer: ViewDep,
) -> ApiResponse[NodeValueOut]:
    """读取节点当前值。

    Args: instance_id, node_id, container, _viewer。
    """
    return ok(await container.nodes.read_value(instance_id, node_id))


async def _write_once(
    container: Container,
    operator: CallerContext,
    key: str | None,
    target: tuple[uuid.UUID, uuid.UUID],
    value: object,
) -> NodeWriteOut:
    """按幂等键执行单节点写值。

    Args: container, operator, key, target（实例与节点标识）, value。
    """
    instance_id, node_id = target
    write = partial(container.nodes.write_value, instance_id, node_id, value)
    store = replace(container.idempotency, should_reserve_full_window=True)
    return await store.run_once(
        endpoint=f"write_node_value:{instance_id}:{node_id}",
        key=key,
        caller=operator.user_id,
        model=NodeWriteOut,
        action=write,
    )


@router.post(
    "/{node_id}:write",
    response_model=ApiResponse[NodeWriteOut],
    summary="写节点值",
)
async def write_node_value(
    instance_id: uuid.UUID,
    node_id: uuid.UUID,
    payload: NodeWriteIn,
    container: ContainerDep,
    *,
    key: KeyDep,
    operator: OperateDep,
) -> ApiResponse[NodeWriteOut]:
    """写入指定节点值。

    Args: instance_id, node_id, payload, container, key, operator。
    """
    target = (instance_id, node_id)
    return ok(
        await _write_once(container, operator, key, target, payload.value)
    )

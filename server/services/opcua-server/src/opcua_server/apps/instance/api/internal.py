"""提供内部批量解析节点与批量写值 HTTP 路由。"""

import uuid
from dataclasses import replace
from functools import partial
from typing import Annotated

from fastapi import APIRouter, Depends

from lib.web import ApiResponse, ok
from opcua_server.apps.instance.deps import (
    get_container,
    get_idempotency_key,
    require_service_key,
)
from opcua_server.apps.instance.schemas import (
    NodeBatchWriteIn,
    NodeBatchWriteOut,
    NodeResolveIn,
    NodeResolveOut,
)
from opcua_server.container import Container
from opcua_server.settings import INTERNAL_PREFIX

router = APIRouter(
    prefix=f"{INTERNAL_PREFIX}/opcua",
    tags=["internal"],
    dependencies=[Depends(require_service_key)],
    include_in_schema=False,
)

ContainerDep = Annotated[Container, Depends(get_container)]
KeyDep = Annotated[str | None, Depends(get_idempotency_key)]

_SERVICE_CALLER = uuid.UUID(int=0)  # 内部服务幂等调用方标识


@router.post(
    "/nodes:resolve",
    response_model=ApiResponse[NodeResolveOut],
    summary="批量解析节点",
)
async def resolve_nodes(
    payload: NodeResolveIn, container: ContainerDep
) -> ApiResponse[NodeResolveOut]:
    """批量解析节点标识、NodeId 与数据类型。

    Args: payload, container。
    """
    return ok(
        await container.node_batch.resolve(payload.instance_id, payload.ids)
    )


async def _write_once(
    container: Container, key: str | None, payload: NodeBatchWriteIn
) -> NodeBatchWriteOut:
    """按幂等键执行批量节点写值。

    Args: container, key, payload。
    """
    write = partial(
        container.node_batch.write_many, payload.instance_id, payload.items
    )
    store = replace(container.idempotency, should_reserve_full_window=True)
    return await store.run_once(
        endpoint=f"write_nodes_batch:{payload.instance_id}",
        key=key,
        caller=_SERVICE_CALLER,
        model=NodeBatchWriteOut,
        action=write,
    )


@router.post(
    "/nodes:write",
    response_model=ApiResponse[NodeBatchWriteOut],
    summary="批量写节点值",
)
async def write_nodes(
    payload: NodeBatchWriteIn, container: ContainerDep, *, key: KeyDep
) -> ApiResponse[NodeBatchWriteOut]:
    """批量写入同一实例的节点值。

    Args: payload, container, key。
    """
    return ok(await _write_once(container, key, payload))

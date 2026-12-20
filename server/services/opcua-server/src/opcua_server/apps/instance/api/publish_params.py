"""提供 OPC UA 实时推送参数 HTTP 路由。"""

from typing import Annotated

from fastapi import APIRouter, Depends

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from opcua_server.apps.instance.deps import (
    PERM_MANAGE,
    PERM_VIEW,
    get_container,
    require,
)
from opcua_server.apps.instance.schemas.publish_params import (
    PublishParamOut,
    PublishPatch,
)
from opcua_server.apps.instance.services import publish_params
from opcua_server.container import Container
from opcua_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/runtime-params", tags=["runtime-params"]
)
ContainerDep = Annotated[Container, Depends(get_container)]
ViewDep = Annotated[CallerContext, Depends(require(PERM_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(PERM_MANAGE))]


@router.get("")
async def read_params(
    container: ContainerDep, _viewer: ViewDep
) -> ApiResponse[list[PublishParamOut]]:
    """读取 OPC UA 推送参数与当前覆盖状态。

    Args: container, _viewer。
    """
    return ok(await publish_params.read(container))


@router.put("/opcua")
async def write_params(
    container: ContainerDep, caller: ManageDep, payload: PublishPatch
) -> ApiResponse[list[PublishParamOut]]:
    """修改 OPC UA 推送参数。

    Args: container, caller, payload。
    """
    return ok(await publish_params.update(container, caller, payload))


@router.post("/opcua:reset")
async def reset_params(
    container: ContainerDep, caller: ManageDep
) -> ApiResponse[list[PublishParamOut]]:
    """恢复 OPC UA 推送参数为默认值。

    Args: container, caller。
    """
    return ok(await publish_params.update(container, caller, None))

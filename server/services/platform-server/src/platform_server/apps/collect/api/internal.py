"""采集域内部 HTTP 路由，提供面向服务间调用的全量采集计划接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from collectwire import CollectPlan
from lib.web import ApiResponse, ok
from platform_server.apps.collect.deps import (
    get_container,
    get_session,
    require_service_key,
)
from platform_server.apps.collect.services import (
    CredentialCipher,
    plan_service,
)
from platform_server.container import Container
from platform_server.settings import INTERNAL_PREFIX

router = APIRouter(
    prefix=INTERNAL_PREFIX,
    tags=["internal"],
    dependencies=[Depends(require_service_key)],
    include_in_schema=False,
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]


def get_cipher(
    container: Annotated[Container, Depends(get_container)],
) -> CredentialCipher:
    """获取凭证加解密器。

    Args: container。
    """
    return container.credential_cipher


CipherDep = Annotated[CredentialCipher, Depends(get_cipher)]


@router.get(
    "/collect-plan",
    response_model=ApiResponse[CollectPlan],
    summary="全量采集计划",
)
async def read_collect_plan(
    session: SessionDep, cipher: CipherDep
) -> ApiResponse[CollectPlan]:
    """返回带版本号的全量采集计划。

    Args: session, cipher。
    """
    return ok(await plan_service.build_plan(session, cipher=cipher))

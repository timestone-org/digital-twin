"""提供 API 密钥的查询、签发与吊销接口。

明文密钥仅在签发响应中返回一次，不提供物理删除接口，统一通过吊销保留审计记录。
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.catalog import USER_MANAGE, USER_VIEW
from auth_server.apps.auth.deps import (
    get_container,
    get_detached_operation,
    get_session,
    require_codes,
    require_detached,
    require_serialized_operation,
)
from auth_server.apps.auth.schemas import (
    ApiKeyCreateIn,
    ApiKeyFilters,
    ApiKeyOut,
    ApiKeySecretOut,
)
from auth_server.apps.auth.services import (
    DetachedOperation,
    Operation,
    api_key_service,
)
from auth_server.container import Container
from auth_server.settings import API_PREFIX
from lib.web import ApiResponse, Page, PageParams, ok, page_params

router = APIRouter(prefix=f"{API_PREFIX}/api-keys", tags=["api-key"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]
PageDep = Annotated[PageParams, Depends(page_params)]
DetachedOperationDep = Annotated[
    DetachedOperation, Depends(get_detached_operation)
]
ViewDep = Annotated[None, Depends(require_codes(USER_VIEW))]
DetachedManageDep = Annotated[None, Depends(require_detached(USER_MANAGE))]
RevokeOperationDep = Annotated[
    Operation, Depends(require_serialized_operation(USER_MANAGE))
]


def api_key_filters(
    user_id: uuid.UUID | None = None, should_include_revoked: bool = False
) -> ApiKeyFilters:
    """构建 API 密钥列表过滤条件。

    Args: user_id, should_include_revoked。
    """
    return ApiKeyFilters(
        user_id=user_id, should_include_revoked=should_include_revoked
    )


FiltersDep = Annotated[ApiKeyFilters, Depends(api_key_filters)]


@router.get(
    "", response_model=ApiResponse[Page[ApiKeyOut]], summary="API 密钥列表"
)
async def list_api_keys(
    session: SessionDep,
    container: ContainerDep,
    page: PageDep,
    filters: FiltersDep,
    _viewer: ViewDep,
) -> ApiResponse[Page[ApiKeyOut]]:
    """分页查询 API 密钥列表（仅返回前缀）。

    Args: session, container, page, filters, _viewer。
    """
    result = await api_key_service.list_keys(
        session,
        filters=filters,
        page=page,
        now=container.api_keys.clock(),
    )
    return ok(result)


@router.post(
    "",
    response_model=ApiResponse[ApiKeySecretOut],
    status_code=status.HTTP_201_CREATED,
    summary="签发 API 密钥",
)
async def issue_api_key(
    payload: ApiKeyCreateIn,
    container: ContainerDep,
    operation: DetachedOperationDep,
    _manager: DetachedManageDep,
) -> ApiResponse[ApiKeySecretOut]:
    """签发 API 密钥，目标账号权限高于操作者时拒绝。

    Args: payload, container, operation, _manager。
    """
    created = await container.api_keys.issue_with_sessions(
        container.database.session, operation, payload=payload
    )
    return ok(created, message="密钥已签发，明文只显示这一次")


@router.post(
    "/{key_id}:revoke",
    response_model=ApiResponse[ApiKeyOut],
    summary="吊销 API 密钥",
)
async def revoke_api_key(
    key_id: uuid.UUID,
    session: SessionDep,
    container: ContainerDep,
    operation: RevokeOperationDep,
) -> ApiResponse[ApiKeyOut]:
    """吊销指定 API 密钥，重复吊销保持幂等。

    Args: key_id, session, container, operation。
    """
    revoked = await container.api_keys.revoke(session, operation, key_id=key_id)
    return ok(revoked, message="密钥已吊销")

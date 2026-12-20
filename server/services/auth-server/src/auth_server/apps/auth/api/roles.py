"""角色面供查看用户与管理角色的操作者读取，写用 `role:manage`。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.catalog import ROLE_MANAGE, USER_VIEW
from auth_server.apps.auth.deps import (
    get_session,
    require,
    require_serialized_operation,
)
from auth_server.apps.auth.schemas import (
    RoleCreateIn,
    RoleOut,
    RolePermissionsIn,
    RoleUpdateIn,
)
from auth_server.apps.auth.services import Identity, Operation, role_service
from auth_server.settings import API_PREFIX
from lib.web import ApiResponse, Page, PageParams, ok, page_params

router = APIRouter(prefix=f"{API_PREFIX}/roles", tags=["role"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
PageDep = Annotated[PageParams, Depends(page_params)]
ViewDep = Annotated[
    Identity, Depends(require(USER_VIEW, ROLE_MANAGE, mode="any"))
]
RoleEditDep = Annotated[
    Operation, Depends(require_serialized_operation(ROLE_MANAGE))
]


@router.get("", response_model=ApiResponse[Page[RoleOut]], summary="角色列表")
async def list_roles(
    session: SessionDep,
    page: PageDep,
    _viewer: ViewDep,
    q: str | None = None,
    sort: str | None = None,
) -> ApiResponse[Page[RoleOut]]:
    """分页列出角色，允许 `user:view` 或 `role:manage`。

    Args: session, page, _viewer, q, sort。
    """
    result = await role_service.list_roles(
        session, keyword=q, page=page, sort=sort
    )
    return ok(result)


@router.post(
    "",
    response_model=ApiResponse[RoleOut],
    status_code=status.HTTP_201_CREATED,
    summary="创建角色",
)
async def create_role(
    payload: RoleCreateIn,
    session: SessionDep,
    operation: RoleEditDep,
) -> ApiResponse[RoleOut]:
    """创建角色并可同时授予权限码。

    Args: payload, session, operation。
    """
    created = await role_service.create_role(
        session, operation, payload=payload
    )
    return ok(created, message="角色已创建")


@router.get(
    "/{role_id}",
    response_model=ApiResponse[RoleOut],
    summary="角色详情",
)
async def read_role(
    role_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[RoleOut]:
    """查询角色详情，允许 `user:view` 或 `role:manage`。

    Args: role_id, session, _viewer。
    """
    return ok(await role_service.get_role(session, role_id))


@router.patch(
    "/{role_id}",
    response_model=ApiResponse[RoleOut],
    summary="更新角色",
)
async def update_role(
    role_id: uuid.UUID,
    payload: RoleUpdateIn,
    session: SessionDep,
    operation: RoleEditDep,
) -> ApiResponse[RoleOut]:
    """更新角色信息，内置角色仅允许修改描述。

    Args: role_id, payload, session, operation。
    """
    updated = await role_service.update_role(
        session, operation, role_id=role_id, payload=payload
    )
    return ok(updated, message="角色已更新")


@router.put(
    "/{role_id}/permissions",
    response_model=ApiResponse[RoleOut],
    summary="覆盖式设置角色权限",
)
async def set_role_permissions(
    role_id: uuid.UUID,
    payload: RolePermissionsIn,
    session: SessionDep,
    operation: RoleEditDep,
) -> ApiResponse[RoleOut]:
    """覆盖式设置角色权限，受授予不超过自身与角色不高于自身约束。

    Args: role_id, payload, session, operation。
    """
    updated = await role_service.set_role_permissions(
        session, operation, role_id=role_id, payload=payload
    )
    return ok(updated, message="角色权限已更新")


@router.delete(
    "/{role_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除角色",
)
async def delete_role(
    role_id: uuid.UUID,
    session: SessionDep,
    operation: RoleEditDep,
) -> Response:
    """删除角色，内置角色或仍有关联用户的角色不可删。

    Args: role_id, session, operation。
    """
    await role_service.delete_role(session, operation, role_id=role_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)

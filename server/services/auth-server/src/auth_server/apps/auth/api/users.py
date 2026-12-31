"""提供当前用户自服务与用户账号管理、角色及直权分配接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.catalog import (
    USER_DELETE,
    USER_GRANT,
    USER_MANAGE,
    USER_VIEW,
)
from auth_server.apps.auth.deps import (
    get_container,
    get_detached_active_user,
    get_detached_operation,
    get_identity,
    get_session,
    require_codes,
    require_detached,
    require_serialized_operation,
)
from auth_server.apps.auth.schemas import (
    AssignRoleIn,
    ChangePasswordIn,
    MeUpdateIn,
    ResetPasswordIn,
    SetPermissionsIn,
    UserCreateIn,
    UserDetailOut,
    UserFilters,
    UserListItemOut,
    UserUpdateIn,
)
from auth_server.apps.auth.services import (
    ActiveUserCredentials,
    DetachedOperation,
    Identity,
    Operation,
    grant_service,
    user_service,
)
from auth_server.apps.auth.services.presenters import to_user_detail
from auth_server.container import Container
from auth_server.settings import API_PREFIX
from lib.web import ApiResponse, Page, PageParams, ok, page_params

router = APIRouter(prefix=f"{API_PREFIX}/users", tags=["user"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]
MeDep = Annotated[Identity, Depends(get_identity)]
DetachedMeDep = Annotated[
    ActiveUserCredentials, Depends(get_detached_active_user)
]
PageDep = Annotated[PageParams, Depends(page_params)]
DetachedOperationDep = Annotated[
    DetachedOperation, Depends(get_detached_operation)
]


def user_filters(
    q: str | None = None,
    is_active: bool | None = None,
    role_id: uuid.UUID | None = None,
) -> UserFilters:
    """构建用户列表过滤条件。

    Args: q, is_active, role_id。
    """
    return UserFilters(q=q, is_active=is_active, role_id=role_id)


FiltersDep = Annotated[UserFilters, Depends(user_filters)]
ViewDep = Annotated[None, Depends(require_codes(USER_VIEW))]
DetachedManageDep = Annotated[None, Depends(require_detached(USER_MANAGE))]
DetachedCreateDep = Annotated[
    None, Depends(require_detached(USER_MANAGE, USER_GRANT))
]
DeleteOperationDep = Annotated[
    Operation, Depends(require_serialized_operation(USER_DELETE))
]
GrantOperationDep = Annotated[
    Operation, Depends(require_serialized_operation(USER_GRANT))
]
StatusOperationDep = Annotated[
    Operation, Depends(require_serialized_operation(USER_MANAGE))
]


@router.get(
    "/me",
    response_model=ApiResponse[UserDetailOut],
    summary="当前用户（含权限码）",
)
async def read_me(identity: MeDep) -> ApiResponse[UserDetailOut]:
    """获取当前登录用户的资料与权限码。

    Args: identity。
    """
    return ok(to_user_detail(identity))


@router.patch(
    "/me",
    response_model=ApiResponse[UserDetailOut],
    summary="改自己的资料",
)
async def update_me(
    payload: MeUpdateIn,
    session: SessionDep,
    container: ContainerDep,
    identity: MeDep,
) -> ApiResponse[UserDetailOut]:
    """更新当前登录用户的个人资料。

    Args: payload, session, container, identity。
    """
    updated = await container.auth.update_me(
        session, identity=identity, payload=payload
    )
    return ok(updated, message="资料已更新")


@router.post(
    "/me:change-password",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="改自己的密码",
)
async def change_my_password(
    payload: ChangePasswordIn,
    container: ContainerDep,
    identity: DetachedMeDep,
) -> Response:
    """校验旧密码后修改当前登录用户的密码。

    Args: payload, container, identity。
    """
    await container.auth.change_password_with_sessions(
        container.database.session,
        user_id=identity.user_id,
        current_hashed_password=identity.hashed_password,
        payload=payload,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "",
    response_model=ApiResponse[Page[UserListItemOut]],
    summary="用户列表",
)
async def list_users(
    session: SessionDep,
    page: PageDep,
    filters: FiltersDep,
    _viewer: ViewDep,
    sort: str | None = None,
) -> ApiResponse[Page[UserListItemOut]]:
    """分页查询用户列表。

    Args: session, page, filters, _viewer, sort。
    """
    result = await user_service.list_users(
        session, filters=filters, page=page, sort=sort
    )
    return ok(result)


@router.post(
    "",
    response_model=ApiResponse[UserDetailOut],
    status_code=status.HTTP_201_CREATED,
    summary="创建用户",
)
async def create_user(
    payload: UserCreateIn,
    container: ContainerDep,
    operation: DetachedOperationDep,
    _creator: DetachedCreateDep,
) -> ApiResponse[UserDetailOut]:
    """创建用户账号并授予初始角色。

    Args: payload, container, operation, _creator。
    """
    created = await user_service.create_user_with_sessions(
        container.database.session,
        operation,
        payload=payload,
        hasher=container.hasher,
    )
    return ok(created, message="用户已创建")


@router.get(
    "/{user_id}",
    response_model=ApiResponse[UserDetailOut],
    summary="用户详情",
)
async def read_user(
    user_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[UserDetailOut]:
    """获取指定用户详情。

    Args: user_id, session, _viewer。
    """
    return ok(await user_service.get_user(session, user_id))


@router.patch(
    "/{user_id}",
    response_model=ApiResponse[UserDetailOut],
    summary="更新用户资料",
)
async def update_user(
    user_id: uuid.UUID,
    payload: UserUpdateIn,
    session: SessionDep,
    operation: StatusOperationDep,
) -> ApiResponse[UserDetailOut]:
    """更新指定用户的资料。

    Args: user_id, payload, session, operation。
    """
    updated = await user_service.update_user(
        session, operation, user_id=user_id, payload=payload
    )
    return ok(updated, message="用户已更新")


@router.delete(
    "/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除用户",
)
async def delete_user(
    user_id: uuid.UUID,
    session: SessionDep,
    operation: DeleteOperationDep,
) -> Response:
    """删除指定用户账号。

    Args: user_id, session, operation。
    """
    await user_service.delete_user(session, operation, user_id=user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{user_id}:activate",
    response_model=ApiResponse[UserDetailOut],
    summary="启用账号",
)
async def activate_user(
    user_id: uuid.UUID,
    session: SessionDep,
    operation: StatusOperationDep,
) -> ApiResponse[UserDetailOut]:
    """启用指定用户账号。

    Args: user_id, session, operation。
    """
    updated = await user_service.set_active(
        session, operation, user_id=user_id, is_active=True
    )
    return ok(updated, message="账号已启用")


@router.post(
    "/{user_id}:deactivate",
    response_model=ApiResponse[UserDetailOut],
    summary="停用账号",
)
async def deactivate_user(
    user_id: uuid.UUID,
    session: SessionDep,
    operation: StatusOperationDep,
) -> ApiResponse[UserDetailOut]:
    """停用指定用户账号。

    Args: user_id, session, operation。
    """
    updated = await user_service.set_active(
        session, operation, user_id=user_id, is_active=False
    )
    return ok(updated, message="账号已停用")


@router.post(
    "/{user_id}:reset-password",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="重置他人密码",
)
async def reset_password(
    user_id: uuid.UUID,
    payload: ResetPasswordIn,
    container: ContainerDep,
    operation: DetachedOperationDep,
    _manager: DetachedManageDep,
) -> Response:
    """重置指定用户的密码。

    Args: user_id, payload, container, operation, _manager。
    """
    await user_service.reset_password_with_sessions(
        container.database.session,
        operation,
        user_id=user_id,
        payload=payload,
        hasher=container.hasher,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{user_id}:assign-role",
    response_model=ApiResponse[UserDetailOut],
    summary="改派角色",
)
async def assign_role(
    user_id: uuid.UUID,
    payload: AssignRoleIn,
    session: SessionDep,
    operation: GrantOperationDep,
) -> ApiResponse[UserDetailOut]:
    """为指定用户改派角色。

    Args: user_id, payload, session, operation。
    """
    updated = await grant_service.assign_role(
        session, operation, user_id=user_id, payload=payload
    )
    return ok(updated, message="角色已改派")


@router.put(
    "/{user_id}/permissions",
    response_model=ApiResponse[UserDetailOut],
    summary="覆盖式写用户直权",
)
async def set_permissions(
    user_id: uuid.UUID,
    payload: SetPermissionsIn,
    session: SessionDep,
    operation: GrantOperationDep,
) -> ApiResponse[UserDetailOut]:
    """覆盖式设置指定用户的直接权限。

    Args: user_id, payload, session, operation。
    """
    updated = await grant_service.set_direct_permissions(
        session, operation, user_id=user_id, payload=payload
    )
    return ok(updated, message="直权已更新")

"""提供集群内部调用的鉴权、身份头重签、权限回查与权限码目录接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth import catalog
from auth_server.apps.auth.deps import (
    get_container,
    get_session,
    require_service_key,
)
from auth_server.apps.auth.errors import AccountDisabled
from auth_server.apps.auth.schemas import PermissionCodesOut, UserDetailOut
from auth_server.apps.auth.services import load_identity_by_id
from auth_server.apps.auth.services.presenters import to_user_detail
from auth_server.container import Container
from auth_server.settings import INTERNAL_PREFIX
from lib.web import ApiResponse, ok

router = APIRouter(
    prefix=INTERNAL_PREFIX,
    tags=["internal"],
    dependencies=[Depends(require_service_key)],
    include_in_schema=False,
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]

HEADER_USER_LOOKUP = "X-Auth-User-Lookup"  # 用户不存在标记头


@router.get("/verify", summary="边缘鉴权子请求")
async def verify(
    container: ContainerDep,
    authorization: Annotated[str | None, Header()] = None,
    x_original_uri: Annotated[str | None, Header()] = None,
    x_original_method: Annotated[str | None, Header()] = None,
) -> Response:
    """校验请求身份与路由访问规则并返回身份签名头。

    Args: container, authorization, x_original_uri, x_original_method。
    """
    headers = await container.verify.verify(
        container.database.session,
        authorization=authorization,
        path=x_original_uri or "/",
        method=x_original_method or "GET",
    )
    return Response(status_code=status.HTTP_200_OK, headers=headers)


@router.get("/users/{user_id}/edge-headers", summary="重新签发身份头")
async def reissue_edge_headers(
    user_id: uuid.UUID, session: SessionDep, container: ContainerDep
) -> Response:
    """按用户 ID 重新签发身份签名头，停用账号予以拒绝。

    Args: user_id, session, container。
    """
    identity = await load_identity_by_id(session, user_id)
    if identity is None:
        return Response(
            status_code=status.HTTP_404_NOT_FOUND,
            headers={HEADER_USER_LOOKUP: "miss"},
        )
    if not identity.user.is_active:
        raise AccountDisabled("账号已停用")
    return Response(
        status_code=status.HTTP_200_OK,
        headers=container.verify.build_headers(identity),
    )


@router.get(
    "/users/{user_id}/permissions",
    response_model=ApiResponse[UserDetailOut],
    summary="回查用户权限",
)
async def read_user_permissions(
    user_id: uuid.UUID, session: SessionDep
) -> ApiResponse[UserDetailOut] | Response:
    """按用户 ID 回查用户详情与权限集合。

    Args: user_id, session。
    """
    identity = await load_identity_by_id(session, user_id)
    if identity is None:
        return Response(
            status_code=status.HTTP_404_NOT_FOUND,
            headers={HEADER_USER_LOOKUP: "miss"},
        )
    return ok(to_user_detail(identity))


@router.get(
    "/permission-codes",
    response_model=ApiResponse[PermissionCodesOut],
    summary="权限码字面量全集",
)
async def read_permission_codes() -> ApiResponse[PermissionCodesOut]:
    """返回系统权限码全集，契约见 ADR-0007。"""
    return ok(PermissionCodesOut(codes=sorted(catalog.ALL_CODES)))

"""权限目录供查看用户及配置角色、路由规则的操作者读取。"""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.catalog import (
    ROLE_MANAGE,
    ROUTE_RULE_MANAGE,
    USER_VIEW,
)
from auth_server.apps.auth.deps import get_session, require_codes
from auth_server.apps.auth.schemas import PermissionCatalogOut
from auth_server.apps.auth.services import permission_service
from auth_server.settings import API_PREFIX
from lib.web import ApiResponse, ok

router = APIRouter(prefix=f"{API_PREFIX}/permissions", tags=["permission"])

CatalogReaderDep = Annotated[
    None,
    Depends(
        require_codes(USER_VIEW, ROLE_MANAGE, ROUTE_RULE_MANAGE, mode="any")
    ),
]


@router.get(
    "",
    response_model=ApiResponse[PermissionCatalogOut],
    summary="权限目录",
)
async def read_catalog(
    session: Annotated[AsyncSession, Depends(get_session)],
    _reader: CatalogReaderDep,
) -> ApiResponse[PermissionCatalogOut]:
    """返回权限目录，允许 `user:view`、`role:manage` 或 `route_rule:manage`。

    Args: session, _reader。
    """
    return ok(await permission_service.get_catalog(session))

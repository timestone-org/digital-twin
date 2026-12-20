"""验证授权写路径在事务锁后的账号状态、权限复核与冲突映射契约。"""

import uuid
from unittest.mock import AsyncMock

import pytest
from fastapi.routing import APIRoute
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.api import api_keys, roles, users
from auth_server.apps.auth.catalog import ROLE_MANAGE, USER_GRANT
from auth_server.apps.auth.crud import permission_crud, role_crud, user_crud
from auth_server.apps.auth.errors import (
    AccountDisabled,
    PermissionRequired,
    TokenInvalid,
)
from auth_server.apps.auth.models import Role, User
from auth_server.apps.auth.services import (
    grant_service,
    role_service,
    user_service,
)
from auth_server.apps.auth.services.grant_service import lock_operator_for_write
from auth_server.apps.auth.services.identity import Identity, Operation
from lib.errors import Conflict, NotFound


@pytest.mark.parametrize(
    ("is_missing", "expected"), [(False, AccountDisabled), (True, TokenInvalid)]
)
async def test_write_rechecks_account_state_under_the_lock(
    monkeypatch: pytest.MonkeyPatch,
    is_missing: bool,
    expected: type[Exception],
) -> None:
    """验证锁内复核会在账号停用或缺失时拒绝写入。

    Args: monkeypatch, is_missing, expected。
    """
    user_id = uuid.uuid4()
    user = None if is_missing else User(id=user_id, is_active=False)
    acquire = AsyncMock(return_value=True)
    reload_user = AsyncMock(return_value=user)
    monkeypatch.setattr(permission_crud, "try_lock_authorization", acquire)
    monkeypatch.setattr(user_crud, "get_with_role", reload_user)

    async with AsyncSession() as session:
        with pytest.raises(expected):
            await lock_operator_for_write(session, user_id, ROLE_MANAGE)
        acquire.assert_awaited_once_with(session)
        reload_user.assert_awaited_once_with(
            session, user_id, should_refresh=True
        )


async def test_write_requires_all_permissions_on_the_reloaded_operator(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证锁内重读的操作者需具备全部所需权限。

    Args: monkeypatch。
    """
    user = User(id=uuid.uuid4(), is_active=True)
    current = Identity(
        user,
        frozenset({ROLE_MANAGE}),
        frozenset(),
        frozenset({ROLE_MANAGE, USER_GRANT}),
    )
    monkeypatch.setattr(
        permission_crud, "try_lock_authorization", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(
        user_crud, "get_with_role", AsyncMock(return_value=user)
    )
    monkeypatch.setattr(
        grant_service, "load_identity", AsyncMock(return_value=current)
    )

    async with AsyncSession() as session:
        with pytest.raises(PermissionRequired):
            await lock_operator_for_write(
                session, user.id, ROLE_MANAGE, USER_GRANT
            )


def _route_has_serialized_lock(route_dependant: object) -> bool:
    """判断路由依赖树中是否包含写路径串行锁依赖。

    Args: route_dependant。
    """
    stack = [route_dependant]
    while stack:
        current = stack.pop()
        call = getattr(current, "call", None)
        if call is not None and getattr(
            call, "__auth_serialized_lock__", False
        ):
            return True
        stack.extend(getattr(current, "dependencies", ()))
    return False


@pytest.mark.parametrize(
    ("router_name", "endpoint_name"),
    [
        ("roles", "create_role"),
        ("roles", "update_role"),
        ("roles", "set_role_permissions"),
        ("roles", "delete_role"),
        ("users", "update_user"),
        ("users", "delete_user"),
        ("users", "activate_user"),
        ("users", "deactivate_user"),
        ("users", "assign_role"),
        ("users", "set_permissions"),
        ("api_keys", "revoke_api_key"),
    ],
)
def test_authorization_write_routes_serialize_under_mutation_lock(
    router_name: str, endpoint_name: str
) -> None:
    """验证授权写端点均受事务串行锁保护。

    Args: router_name, endpoint_name。
    """
    routers = {
        "roles": roles.router,
        "users": users.router,
        "api_keys": api_keys.router,
    }
    matches = [
        route
        for route in routers[router_name].routes
        if isinstance(route, APIRoute)
        and route.endpoint.__name__ == endpoint_name
    ]
    assert len(matches) == 1
    assert _route_has_serialized_lock(matches[0].dependant)


def test_read_route_does_not_claim_serialized_lock() -> None:
    """验证只读端点未声明事务串行锁依赖。"""
    matches = [
        route
        for route in roles.router.routes
        if isinstance(route, APIRoute)
        and route.endpoint.__name__ == "list_roles"
    ]
    assert len(matches) == 1
    assert not _route_has_serialized_lock(matches[0].dependant)


async def test_delete_role_maps_fk_integrity_error_to_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除角色触发外键冲突时映射为冲突异常。

    Args: monkeypatch。
    """
    role = Role(id=uuid.uuid4(), name="custom", is_builtin=False)
    operator = Identity(
        User(id=uuid.uuid4(), is_active=True),
        frozenset({ROLE_MANAGE}),
        frozenset(),
        frozenset({ROLE_MANAGE}),
    )
    op = Operation(operator=operator, source_ip=None)
    monkeypatch.setattr(role_crud, "get", AsyncMock(return_value=role))
    monkeypatch.setattr(
        role_crud, "codes_of", AsyncMock(return_value=frozenset())
    )
    monkeypatch.setattr(user_crud, "count_by_role", AsyncMock(return_value=0))
    monkeypatch.setattr(role_crud, "delete", AsyncMock())

    session = AsyncMock(spec=AsyncSession)
    session.flush = AsyncMock(
        side_effect=IntegrityError("DELETE", {}, Exception("fk violation"))
    )
    with pytest.raises(Conflict, match="改派"):
        await role_service.delete_role(session, op, role_id=role.id)


async def test_user_flush_maps_fk_error_to_not_found_instead_of_409() -> None:
    """验证用户写入遇到外键冲突时返回资源不存在而非占用冲突。"""

    class FakePgFkError(Exception):
        """模拟数据库外键违规异常。"""

        sqlstate = "23503"

    session = AsyncMock(spec=AsyncSession)
    session.flush = AsyncMock(
        side_effect=IntegrityError("INSERT", {}, FakePgFkError())
    )
    with pytest.raises(NotFound, match="角色不存在"):
        await user_service._flush(session)

    session.flush = AsyncMock(
        side_effect=IntegrityError("INSERT", {}, Exception("unique violation"))
    )
    with pytest.raises(Conflict, match="用户名或邮箱已被占用"):
        await user_service._flush(session)

"""授权写路径以事务锁后的账号状态和有效权限为准。"""

import uuid
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.catalog import ROLE_MANAGE, USER_GRANT
from auth_server.apps.auth.crud import permission_crud, user_crud
from auth_server.apps.auth.errors import (
    AccountDisabled,
    PermissionRequired,
    TokenInvalid,
)
from auth_server.apps.auth.models import User
from auth_server.apps.auth.services import grant_service
from auth_server.apps.auth.services.grant_service import lock_operator_for_write
from auth_server.apps.auth.services.identity import Identity


@pytest.mark.parametrize(
    ("is_missing", "expected"), [(False, AccountDisabled), (True, TokenInvalid)]
)
async def test_write_rechecks_account_state_under_the_lock(
    monkeypatch: pytest.MonkeyPatch,
    is_missing: bool,
    expected: type[Exception],
) -> None:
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

"""验证角色、用户、授权、密钥与权限目录写读路径的精简查库与短路契约。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.catalog import (
    ROLE_MANAGE,
    USER_DELETE,
    USER_GRANT,
    USER_MANAGE,
    USER_VIEW,
)
from auth_server.apps.auth.crud import (
    api_key_crud,
    permission_crud,
    role_crud,
    user_crud,
)
from auth_server.apps.auth.errors import (
    SelfLockout,
    TargetHigherPrivileged,
    TokenInvalid,
)
from auth_server.apps.auth.models import (
    ApiKey,
    Permission,
    Role,
    RolePermission,
    User,
)
from auth_server.apps.auth.schemas import (
    ApiKeyCreateIn,
    AssignRoleIn,
    RoleCreateIn,
    RolePermissionsIn,
    RoleUpdateIn,
    SetPermissionsIn,
    UserUpdateIn,
)
from auth_server.apps.auth.services import (
    api_key_service as api_key_module,
)
from auth_server.apps.auth.services import (
    grant_service,
    permission_service,
    role_service,
    user_service,
)
from auth_server.apps.auth.services import (
    identity as identity_module,
)
from auth_server.apps.auth.services.api_key_service import ApiKeyService
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.apps.auth.services.identity import (
    DetachedOperation,
    Identity,
    Operation,
    require_identity,
)
from auth_server.apps.auth.services.matching import RuleView
from auth_server.apps.auth.services.presenters import to_user_list_item
from auth_server.apps.auth.services.route_rule_service import RouteRuleCache
from auth_server.apps.auth.services.token_service import TokenService
from auth_server.apps.auth.services.verify_service import VerifyService
from lib.auth import JwtCodec, PasswordHasher
from lib.cache import Cache
from lib.errors import NotFound, ValidationFailed
from lib.testing import FrozenClock, InMemoryCache
from lib.utils.timeutils import utcnow

NOW = datetime(2026, 12, 27, 11, 0, tzinfo=UTC)  # 固定测试基准时间
BUILTIN = frozenset(
    {USER_VIEW, USER_MANAGE, USER_DELETE, USER_GRANT, ROLE_MANAGE}
)  # 测试内置码集
HASHER = PasswordHasher()  # 共享口令散列器


class _MemorySession:
    """记录新增对象并支持刷盘与钩子表的最小异步会话替身。"""

    def __init__(self) -> None:
        """初始化记录容器。"""
        self.added: list[object] = []
        self.flushes = 0
        self.info: dict[str, object] = {}

    def add(self, item: object) -> None:
        """收集待持久化对象并补齐主键与时间戳。

        Args: item。
        """
        if isinstance(item, Role):
            item.id = item.id or uuid.uuid4()
            item.is_builtin = bool(item.is_builtin)
            item.created_at = item.created_at or NOW
            item.updated_at = item.updated_at or NOW
        elif isinstance(item, ApiKey):
            item.id = item.id or uuid.uuid4()
            item.created_at = item.created_at or NOW
        self.added.append(item)

    async def flush(self) -> None:
        """记录刷盘次数。"""
        self.flushes += 1


def _make_identity(
    *,
    codes: frozenset[str],
    username: str = "operator",
    is_active: bool = True,
) -> Identity:
    """构造带完整角色与时间戳的测试身份。

    Args: codes, username, is_active。
    """
    role = Role(
        id=uuid.uuid4(),
        name="custom",
        description="desc",
        is_builtin=False,
        created_at=NOW,
        updated_at=NOW,
    )
    user = User(
        id=uuid.uuid4(),
        username=username,
        email=f"{username}@example.com",
        hashed_password="stored-hash",
        full_name=username,
        phone="13800000000",
        is_active=is_active,
        role_id=role.id,
        role=role,
        created_at=NOW,
        updated_at=NOW,
    )
    return Identity(
        user=user,
        role_codes=codes,
        direct_codes=frozenset(),
        builtin_codes=BUILTIN,
    )


async def test_role_create_update_and_permissions_avoid_redundant_queries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证角色创建、更新与权限设置消除重复查库并保留自锁保护。

    Args: monkeypatch。
    """
    super_op = Operation(operator=_make_identity(codes=BUILTIN))
    limited_op = Operation(
        operator=_make_identity(codes=frozenset({USER_VIEW, ROLE_MANAGE}))
    )
    perm_id = uuid.uuid4()
    codes_of_calls = 0
    super_count_calls = 0
    user_count_value = 0

    async def fake_resolve(
        _s: AsyncSession, codes: frozenset[str]
    ) -> dict[str, uuid.UUID]:
        """为请求的权限码生成映射标识。Args: _s, codes。"""
        return dict.fromkeys(codes, perm_id)

    async def fake_codes_of(
        _s: AsyncSession, _rid: uuid.UUID
    ) -> frozenset[str]:
        """统计并返还角色现有权限码。Args: _s, _rid。"""
        nonlocal codes_of_calls
        codes_of_calls += 1
        return frozenset({USER_VIEW})

    async def fake_count_by_role(_s: AsyncSession, _rid: uuid.UUID) -> int:
        """返回预置的角色用户数。Args: _s, _rid。"""
        return user_count_value

    async def fake_count_supers(_s: AsyncSession) -> int:
        """统计全权账号数量查询次数。Args: _s。"""
        nonlocal super_count_calls
        super_count_calls += 1
        return 1 if super_count_calls == 1 else 0

    monkeypatch.setattr(role_service, "resolve_permission_ids", fake_resolve)
    monkeypatch.setattr(role_crud, "codes_of", fake_codes_of)
    monkeypatch.setattr(user_crud, "count_by_role", fake_count_by_role)
    monkeypatch.setattr(role_service, "count_super_admins", fake_count_supers)
    monkeypatch.setattr(role_crud, "replace_permissions", AsyncMock())

    session = _MemorySession()
    as_session = cast("AsyncSession", session)

    created = await role_service.create_role(
        as_session,
        super_op,
        payload=RoleCreateIn(name="r1", description="d", codes=[USER_VIEW]),
    )
    assert created.permissions == [USER_VIEW]
    assert created.user_count == 0
    assert any(isinstance(item, RolePermission) for item in session.added)
    assert codes_of_calls == 0

    empty_role = await role_service.create_role(
        as_session,
        super_op,
        payload=RoleCreateIn(name="r0", codes=[]),
    )
    assert empty_role.permissions == []

    role = Role(
        id=uuid.uuid4(),
        name="custom",
        description="old",
        is_builtin=False,
        created_at=NOW,
        updated_at=NOW,
    )
    monkeypatch.setattr(role_crud, "get", AsyncMock(return_value=role))

    codes_of_calls = 0
    updated_by_limited = await role_service.update_role(
        as_session,
        limited_op,
        role_id=role.id,
        payload=RoleUpdateIn(description="new"),
    )
    assert updated_by_limited.permissions == [USER_VIEW]
    assert codes_of_calls == 1

    codes_of_calls = 0
    await role_service.update_role(
        as_session,
        super_op,
        role_id=role.id,
        payload=RoleUpdateIn(description="super"),
    )
    assert codes_of_calls == 1

    codes_of_calls = 0
    super_count_calls = 0
    await role_service.set_role_permissions(
        as_session,
        super_op,
        role_id=role.id,
        payload=RolePermissionsIn(codes=[USER_VIEW, USER_MANAGE]),
    )
    assert codes_of_calls == 1
    assert super_count_calls == 0

    user_count_value = 2
    codes_of_calls = 0
    super_count_calls = 0
    with pytest.raises(SelfLockout):
        await role_service.set_role_permissions(
            as_session,
            super_op,
            role_id=role.id,
            payload=RolePermissionsIn(codes=[]),
        )
    assert codes_of_calls == 1
    assert super_count_calls == 2


async def test_user_and_grant_writes_short_circuit_and_skip_post_reload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证用户写路径与授权写路径跳过写后重查并对非全权目标短路聚合查询。

    Args: monkeypatch。
    """
    super_op = Operation(operator=_make_identity(codes=BUILTIN, username="adm"))
    limited_op = Operation(
        operator=_make_identity(codes=frozenset({USER_MANAGE}), username="mgr")
    )
    plain_target = _make_identity(codes=frozenset({USER_VIEW}), username="bob")
    super_target = _make_identity(codes=BUILTIN, username="sa2")
    super_counts = 0

    async def count_supers(_s: AsyncSession) -> int:
        """记录全权账号统计调用并返回 1。Args: _s。"""
        nonlocal super_counts
        super_counts += 1
        return 1

    session = _MemorySession()
    as_session = cast("AsyncSession", session)
    monkeypatch.setattr(user_service, "count_super_admins", count_supers)
    monkeypatch.setattr(user_crud, "delete", AsyncMock())

    monkeypatch.setattr(
        user_service, "require_identity", AsyncMock(return_value=plain_target)
    )
    detail = await user_service.get_user(as_session, plain_target.user.id)
    assert detail.username == "bob"

    updated = await user_service.update_user(
        as_session,
        super_op,
        user_id=plain_target.user.id,
        payload=UserUpdateIn(full_name="Bob New"),
    )
    assert updated.full_name == "Bob New"

    await user_service.delete_user(
        as_session, super_op, user_id=plain_target.user.id
    )
    assert super_counts == 0

    deactivated = await user_service.set_active(
        as_session, super_op, user_id=plain_target.user.id, is_active=False
    )
    assert deactivated.is_active is False
    assert plain_target.user.refresh_generation is not None
    assert super_counts == 0

    monkeypatch.setattr(
        user_service, "require_identity", AsyncMock(return_value=super_target)
    )
    with pytest.raises(SelfLockout):
        await user_service.delete_user(
            as_session, super_op, user_id=super_target.user.id
        )
    with pytest.raises(SelfLockout):
        await user_service.set_active(
            as_session, super_op, user_id=super_target.user.id, is_active=False
        )
    assert super_counts == 2

    monkeypatch.setattr(
        user_service,
        "lock_operator_for_write",
        AsyncMock(return_value=super_op.operator),
    )
    monkeypatch.setattr(user_crud, "get", AsyncMock(return_value=None))
    with pytest.raises(NotFound):
        await user_service._persist_password_reset(
            as_session,
            DetachedOperation(operator_id=super_op.operator_id),
            user_id=uuid.uuid4(),
            hashed_password="new",
        )

    monkeypatch.setattr(
        user_service,
        "lock_operator_for_write",
        AsyncMock(return_value=limited_op.operator),
    )
    with pytest.raises(TargetHigherPrivileged):
        await user_service._persist_password_reset(
            as_session,
            DetachedOperation(operator_id=limited_op.operator_id),
            user_id=super_target.user.id,
            hashed_password="new",
        )

    lower_target = _make_identity(codes=frozenset(), username="low")
    monkeypatch.setattr(
        user_service, "require_identity", AsyncMock(return_value=lower_target)
    )
    monkeypatch.setattr(
        user_crud, "rotate_password", AsyncMock(return_value=True)
    )
    await user_service._persist_password_reset(
        as_session,
        DetachedOperation(operator_id=limited_op.operator_id),
        user_id=lower_target.user.id,
        hashed_password="new",
    )

    new_role = Role(
        id=uuid.uuid4(),
        name="viewer2",
        description="",
        is_builtin=False,
        created_at=NOW,
        updated_at=NOW,
    )
    monkeypatch.setattr(
        grant_service, "require_identity", AsyncMock(return_value=plain_target)
    )
    monkeypatch.setattr(role_crud, "get", AsyncMock(return_value=new_role))
    monkeypatch.setattr(
        role_crud, "codes_of", AsyncMock(return_value=frozenset({ROLE_MANAGE}))
    )
    assigned = await grant_service.assign_role(
        as_session,
        super_op,
        user_id=plain_target.user.id,
        payload=AssignRoleIn(role_id=new_role.id),
    )
    assert assigned.role.name == "viewer2"
    assert assigned.role_permissions == [ROLE_MANAGE]

    perm_id = uuid.uuid4()
    monkeypatch.setattr(
        permission_crud,
        "ids_by_codes",
        AsyncMock(return_value={USER_MANAGE: perm_id}),
    )
    monkeypatch.setattr(user_crud, "replace_direct_permissions", AsyncMock())
    granted = await grant_service.set_direct_permissions(
        as_session,
        super_op,
        user_id=plain_target.user.id,
        payload=SetPermissionsIn(codes=[USER_MANAGE]),
    )
    assert granted.direct_permissions == [USER_MANAGE]

    with pytest.raises(ValidationFailed):
        await grant_service.resolve_permission_ids(
            as_session, frozenset({"unknown:code"})
        )


async def test_api_key_minting_and_revocation_enforce_target_privilege_guards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 API 密钥签发与吊销在全权与非全权操作者下的查询短路与拦截。

    Args: monkeypatch。
    """
    super_op = Operation(operator=_make_identity(codes=BUILTIN, username="adm"))
    limited_op = Operation(
        operator=_make_identity(codes=frozenset({USER_MANAGE}), username="mgr")
    )
    higher_owner = _make_identity(codes=BUILTIN, username="boss")
    service = ApiKeyService(
        hasher=BoundedHasher(HASHER, max_concurrency=2, name="test"),
        cache=InMemoryCache(),
        clock=FrozenClock(NOW),
        verify_cache_ttl_s=60,
        touch_interval_s=60,
    )
    session = cast("AsyncSession", _MemorySession())

    monkeypatch.setattr(
        api_key_module,
        "lock_operator_for_write",
        AsyncMock(return_value=super_op.operator),
    )
    monkeypatch.setattr(user_crud, "get", AsyncMock(return_value=None))
    with pytest.raises(NotFound):
        await service._persist_issued(
            session,
            DetachedOperation(operator_id=super_op.operator_id),
            payload=ApiKeyCreateIn(
                name="k", user_id=uuid.uuid4(), expires_in_days=None
            ),
            minted=api_key_module.mint_key(),
            hashed_secret="hashed",
        )

    monkeypatch.setattr(
        api_key_module,
        "lock_operator_for_write",
        AsyncMock(return_value=limited_op.operator),
    )
    monkeypatch.setattr(
        api_key_module,
        "require_identity",
        AsyncMock(return_value=higher_owner),
    )
    with pytest.raises(TargetHigherPrivileged):
        await service._persist_issued(
            session,
            DetachedOperation(operator_id=limited_op.operator_id),
            payload=ApiKeyCreateIn(
                name="k", user_id=higher_owner.user.id, expires_in_days=None
            ),
            minted=api_key_module.mint_key(),
            hashed_secret="hashed",
        )

    lower_owner = _make_identity(codes=frozenset(), username="low")
    monkeypatch.setattr(
        api_key_module,
        "require_identity",
        AsyncMock(return_value=lower_owner),
    )
    issued_low = await service._persist_issued(
        session,
        DetachedOperation(operator_id=limited_op.operator_id),
        payload=ApiKeyCreateIn(
            name="k-low", user_id=lower_owner.user.id, expires_in_days=None
        ),
        minted=api_key_module.mint_key(),
        hashed_secret="hashed",
    )
    assert issued_low.api_key.user_id == lower_owner.user.id

    monkeypatch.setattr(
        api_key_module,
        "require_identity",
        AsyncMock(return_value=higher_owner),
    )

    key_row = ApiKey(
        id=uuid.uuid4(),
        user_id=higher_owner.user.id,
        name="k",
        prefix="abcd1234",
        hashed_secret="h",
        created_at=NOW,
    )
    monkeypatch.setattr(api_key_crud, "get", AsyncMock(return_value=key_row))
    with pytest.raises(TargetHigherPrivileged):
        await service.revoke(session, limited_op, key_id=key_row.id)


async def test_require_identity_permission_catalog_presenter_and_crud_updates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证公共身份查找、权限目录单次转换、列表展示与条件更新原语。

    Args: monkeypatch。
    """
    identity = _make_identity(codes=frozenset({USER_VIEW}))
    session = cast("AsyncSession", _MemorySession())

    monkeypatch.setattr(
        identity_module, "load_identity_by_id", AsyncMock(return_value=None)
    )
    with pytest.raises(NotFound):
        await require_identity(session, uuid.uuid4())

    monkeypatch.setattr(
        identity_module, "load_identity_by_id", AsyncMock(return_value=identity)
    )
    assert await require_identity(session, identity.user.id) is identity

    item = to_user_list_item(identity.user, direct_count=3)
    assert item.direct_permission_count == 3
    assert item.role.name == "custom"

    rows = [
        Permission(
            id=uuid.uuid4(),
            code=USER_VIEW,
            name="查看用户",
            description="d",
            group_code="user",
            group_label="用户",
            sort_order=1,
            kind="view",
            is_builtin=True,
        ),
        Permission(
            id=uuid.uuid4(),
            code=USER_MANAGE,
            name="管理用户",
            description="d",
            group_code="user",
            group_label="用户",
            sort_order=2,
            kind="manage",
            is_builtin=True,
        ),
    ]
    monkeypatch.setattr(
        permission_crud, "list_all", AsyncMock(return_value=rows)
    )
    catalog_out = await permission_service.get_catalog(session)
    assert len(catalog_out.items) == 2
    assert len(catalog_out.groups) == 1
    assert catalog_out.groups[0].items == catalog_out.items
    assert catalog_out.groups[0].items[0] is catalog_out.items[0]

    captured: list[tuple[object, dict[str, Any]]] = []

    async def fake_update_matching(
        _s: AsyncSession,
        target: object,
        conditions: object,
        values: dict[str, Any],
    ) -> int:
        """记录条件更新目标与写入字段并返回更新行数。

        Args: _s, target, conditions, values。
        """
        del conditions
        captured.append((target, values))
        return 1

    monkeypatch.setattr(
        "auth_server.apps.auth.crud.api_key.update_matching",
        fake_update_matching,
    )
    await api_key_crud.touch_if_stale(
        session,
        key_id=uuid.uuid4(),
        at=NOW,
        threshold=NOW - timedelta(seconds=60),
    )
    assert captured[-1] == (ApiKey, {"last_used_at": NOW})

    monkeypatch.setattr(
        "auth_server.apps.auth.crud.user.update_matching",
        fake_update_matching,
    )
    generation = await user_crud.rotate_password_if_matches(
        session,
        user_id=identity.user.id,
        expected_hash="stored-hash",
        replacement="new-hash",
    )
    assert generation is not None
    assert await user_crud.rotate_password(session, identity.user, "newer")

    monkeypatch.setattr(
        "auth_server.apps.auth.crud.user.update_matching",
        AsyncMock(return_value=0),
    )
    assert (
        await user_crud.rotate_password_if_matches(
            session,
            user_id=identity.user.id,
            expected_hash="wrong",
            replacement="new-hash",
        )
        is None
    )
    assert not await user_crud.rotate_password(session, identity.user, "unused")


async def test_verify_service_jwt_path_uses_shared_subject_parser(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证鉴权服务处理 JWT 主体时正确解析合法标识并拒绝非法主体。

    Args: monkeypatch。
    """
    identity = _make_identity(codes=frozenset({USER_VIEW}))
    codec = JwtCodec(
        signing_key="jwt-secret-0123456789abcdef0123456789",
        verification_keys=("jwt-secret-0123456789abcdef0123456789",),
        issuer="auth-server",
    )
    tokens = TokenService(
        codec=codec,
        cache=cast("Cache", InMemoryCache()),
        access_ttl_s=900,
        refresh_ttl_s=3600,
    )
    rules = RouteRuleCache(clock=FrozenClock(NOW))
    monkeypatch.setattr(
        rules,
        "rules",
        AsyncMock(
            return_value=(
                RuleView(
                    path_pattern="/api/v1/auth/users",
                    http_method="GET",
                    permission_codes=frozenset({USER_VIEW}),
                    match_mode="all",
                    priority=100,
                ),
            )
        ),
    )
    monkeypatch.setattr(
        "auth_server.apps.auth.services.verify_service.load_identity_by_id",
        AsyncMock(return_value=identity),
    )
    verify_svc = VerifyService(
        tokens=tokens,
        api_keys=ApiKeyService(
            hasher=BoundedHasher(HASHER, max_concurrency=2, name="k"),
            cache=InMemoryCache(),
            clock=FrozenClock(NOW),
            verify_cache_ttl_s=60,
            touch_interval_s=60,
        ),
        rules=rules,
        signing_secret="s" * 32,
        header_ttl_s=60,
        clock=FrozenClock(NOW),
    )

    @asynccontextmanager
    async def fake_sessions() -> AsyncIterator[AsyncSession]:
        """产出空会话占位。"""
        yield cast("AsyncSession", _MemorySession())

    valid = tokens.issue_pair(identity.user.id, now=utcnow())
    headers = await verify_svc.verify(
        fake_sessions,
        authorization=f"Bearer {valid.access_token}",
        path="/api/v1/auth/users",
        method="GET",
    )
    assert headers["X-Auth-User-Id"] == str(identity.user.id)

    bad_subject, _ = codec.issue(
        subject="not-a-uuid", token_type="access", ttl_s=60, now=utcnow()
    )
    with pytest.raises(TokenInvalid, match="合法标识"):
        await verify_svc.verify(
            fake_sessions,
            authorization=f"Bearer {bad_subject}",
            path="/api/v1/auth/users",
            method="GET",
        )

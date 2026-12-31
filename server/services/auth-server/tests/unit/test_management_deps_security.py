"""验证管理面依赖的双验快速路径、安全隔离边界与串行锁单次鉴权契约。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import cast

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from auth_server.apps.auth.api import sessions as sessions_api
from auth_server.apps.auth.api import users as users_api
from auth_server.apps.auth.catalog import (
    ROLE_MANAGE,
    USER_GRANT,
    USER_MANAGE,
    USER_VIEW,
)
from auth_server.apps.auth.crud import user_crud
from auth_server.apps.auth.deps import (
    REQUIRED_CODES_ATTR,
    REQUIRED_MODE_ATTR,
    SERIALIZED_LOCK_ATTR,
    get_container,
    get_detached_active_user,
    get_detached_operation,
    get_identity,
    get_management_user_id,
    get_operation,
    require,
    require_codes,
    require_detached,
    require_serialized_operation,
)
from auth_server.apps.auth.errors import (
    AccountDisabled,
    PermissionRequired,
    TokenInvalid,
)
from auth_server.apps.auth.models import Role, User
from auth_server.apps.auth.schemas import UserListItemOut
from auth_server.apps.auth.services import user_service
from auth_server.apps.auth.services.identity import Identity
from auth_server.apps.auth.services.token_service import TokenService
from auth_server.container import Container
from auth_server.settings import API_PREFIX
from lib.auth import (
    HEADER_EXPIRES,
    HEADER_NAMED_SIGNATURE,
    HEADER_PERMISSIONS,
    HEADER_ROLE,
    HEADER_SIGNATURE,
    HEADER_TRUNCATED,
    HEADER_USER_ID,
    HEADER_USERNAME,
    JwtCodec,
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
    sign_named_context,
)
from lib.cache import Cache
from lib.testing import FrozenClock, InMemoryCache
from lib.utils.timeutils import utcnow
from lib.web import Page, create_app

NOW = datetime(2026, 12, 27, 10, 0, tzinfo=UTC)  # 固定测试基准时间
SIGNING_SECRET = "edge-signing-secret-0123456789abcdef"  # 边缘签名密钥
SERVICE_KEY = "edge-service-key-0123456789abcdef"  # 边缘服务密钥


class _CountingDatabase:
    """统计短事务开启次数的最小数据库测试替身。"""

    def __init__(self) -> None:
        """初始化会话开启次数与当前并发数。"""
        self.opened_total = 0
        self.open_count = 0

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """产出计数后的占位异步会话。"""
        self.opened_total += 1
        self.open_count += 1
        try:
            yield cast("AsyncSession", object())
        finally:
            self.open_count -= 1


def _token_service() -> TokenService:
    """构造测试用访问令牌服务。"""
    return TokenService(
        codec=JwtCodec(
            signing_key="jwt-secret-0123456789abcdef0123456789",
            verification_keys=("jwt-secret-0123456789abcdef0123456789",),
            issuer="auth-server",
        ),
        cache=cast("Cache", InMemoryCache()),
        access_ttl_s=900,
        refresh_ttl_s=3600,
    )


def _make_container(database: _CountingDatabase) -> Container:
    """构造用于依赖层单测的最小容器替身。

    Args: database。
    """
    signing_secret = SimpleNamespace(get_secret_value=lambda: SIGNING_SECRET)
    service_key = SimpleNamespace(get_secret_value=lambda: SERVICE_KEY)
    return cast(
        "Container",
        SimpleNamespace(
            tokens=_token_service(),
            database=database,
            verify=SimpleNamespace(clock=FrozenClock(NOW)),
            settings=SimpleNamespace(
                edge_signing_secret=signing_secret,
                edge_service_key=service_key,
            ),
        ),
    )


def _make_identity(
    *,
    user_id: uuid.UUID | None = None,
    codes: frozenset[str] = frozenset({USER_VIEW}),
    is_active: bool = True,
) -> Identity:
    """构造测试用账号身份对象。

    Args: user_id, codes, is_active。
    """
    role = Role(id=uuid.uuid4(), name="operator", description="")
    user = User(
        id=user_id or uuid.uuid4(),
        username="alice",
        email="alice@example.com",
        hashed_password="hash",
        role_id=role.id,
        role=role,
        is_active=is_active,
    )
    return Identity(
        user=user,
        role_codes=codes,
        direct_codes=frozenset(),
        builtin_codes=frozenset({USER_VIEW, USER_MANAGE, ROLE_MANAGE}),
    )


def _signed_headers(
    user_id: uuid.UUID,
    codes: frozenset[str],
    *,
    expires_at: int | None = None,
    secret: str = SIGNING_SECRET,
    is_truncated: bool = False,
) -> list[tuple[bytes, bytes]]:
    """构造模拟边缘网关注入的签名身份请求头列表。

    Args: user_id, codes, expires_at, secret, is_truncated。
    """
    exp = (
        int((NOW + timedelta(seconds=60)).timestamp())
        if expires_at is None
        else expires_at
    )
    encoded_role = encode_identity("admin")
    encoded_user = encode_identity("alice")
    encoded_perms = encode_permissions(codes)
    signed = SignedContext(str(user_id), encoded_role, encoded_perms, exp)
    headers = {
        HEADER_USER_ID: str(user_id),
        HEADER_USERNAME: encoded_user,
        HEADER_ROLE: encoded_role,
        HEADER_EXPIRES: str(exp),
        HEADER_SIGNATURE: sign_context(secret, signed),
        HEADER_NAMED_SIGNATURE: sign_named_context(
            secret, signed, encoded_user
        ),
    }
    if is_truncated:
        headers[HEADER_TRUNCATED] = "1"
    else:
        headers[HEADER_PERMISSIONS] = encoded_perms
    return [
        (key.lower().encode("ascii"), value.encode("ascii"))
        for key, value in headers.items()
    ]


def _make_request(
    headers: list[tuple[bytes, bytes]] | None = None,
) -> Request:
    """构造最小 HTTP 请求对象。

    Args: headers。
    """
    return Request(
        {
            "type": "http",
            "headers": headers or [],
            "client": ("10.0.0.8", 12345),
        }
    )


async def test_forged_headers_without_valid_management_jwt_are_rejected() -> (
    None
):
    """验证缺失或非法管理面令牌时即便携带签名头也一律拒绝。"""
    container = _make_container(_CountingDatabase())
    with pytest.raises(TokenInvalid, match="未提供"):
        await get_management_user_id(container, authorization=None)
    with pytest.raises(TokenInvalid):
        await get_management_user_id(
            container, authorization="Bearer forged.jwt.tok"
        )


async def test_api_key_and_embed_session_cannot_bypass_management_gate() -> (
    None
):
    """验证 API 密钥与嵌入会话即使附带合法边缘签名头仍被管理面拒绝。"""
    container = _make_container(_CountingDatabase())
    user_id = uuid.uuid4()
    valid = container.tokens.issue_pair(user_id, now=utcnow())
    assert (
        await get_management_user_id(
            container, authorization=f"Bearer {valid.access_token}"
        )
        == user_id
    )
    embed = container.tokens.issue_embed_access(user_id, now=utcnow())
    with pytest.raises(TokenInvalid, match="API 密钥不能用于账号管理面"):
        await get_management_user_id(
            container, authorization="Bearer dtk_abcd1234_secret"
        )
    with pytest.raises(TokenInvalid, match="嵌入会话不能用于账号管理面"):
        await get_management_user_id(
            container, authorization=f"Bearer {embed.access_token}"
        )


async def test_require_codes_and_detached_use_zero_sql_on_valid_edge_headers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证携带一致的有效边缘签名头时零查库完成闸 2 校验。

    Args: monkeypatch。
    """
    database = _CountingDatabase()
    container = _make_container(database)
    user_id = uuid.uuid4()
    db_lookups = 0

    async def fail_if_called(
        _session: AsyncSession, _uid: uuid.UUID
    ) -> Identity | None:
        """记录意外触发的数据库身份查询。

        Args: _session, _uid。
        """
        nonlocal db_lookups
        db_lookups += 1
        return None

    monkeypatch.setattr(
        "auth_server.apps.auth.deps.load_identity_by_id", fail_if_called
    )
    session = cast("AsyncSession", object())
    headers = _signed_headers(user_id, frozenset({USER_VIEW, USER_MANAGE}))
    request = _make_request(headers)

    read_dep = require_codes(USER_VIEW)
    await read_dep(request, container, user_id, session)

    any_dep = require_codes(ROLE_MANAGE, USER_VIEW, mode="any")
    await any_dep(request, container, user_id, session)

    detached_dep = require_detached(USER_MANAGE)
    await detached_dep(request, container, user_id)

    denied_read = require_codes(ROLE_MANAGE)
    with pytest.raises(PermissionRequired):
        await denied_read(request, container, user_id, session)

    denied_detached = require_detached(ROLE_MANAGE)
    with pytest.raises(PermissionRequired):
        await denied_detached(request, container, user_id)

    assert db_lookups == 0
    assert database.opened_total == 0


@pytest.mark.parametrize(
    "case",
    ["direct", "mismatched_subject", "truncated", "expired", "bad_signature"],
)
async def test_require_codes_and_detached_fall_back_to_db_when_edge_untrusted(
    monkeypatch: pytest.MonkeyPatch,
    case: str,
) -> None:
    """验证直连、主体不匹配、截断、过期或验签失败时无缝回退查库。

    Args: monkeypatch, case。
    """
    database = _CountingDatabase()
    container = _make_container(database)
    identity = _make_identity(codes=frozenset({USER_VIEW}))
    other_id = uuid.uuid4()
    lookups: list[uuid.UUID] = []

    async def load_from_db(
        _session: AsyncSession, uid: uuid.UUID
    ) -> Identity | None:
        """记录回退查库的目标用户标识并返回测试身份。

        Args: _session, uid。
        """
        lookups.append(uid)
        return identity

    monkeypatch.setattr(
        "auth_server.apps.auth.deps.load_identity_by_id", load_from_db
    )
    if case == "direct":
        headers: list[tuple[bytes, bytes]] = []
    elif case == "mismatched_subject":
        headers = _signed_headers(other_id, frozenset({USER_VIEW, USER_MANAGE}))
    elif case == "truncated":
        headers = _signed_headers(
            identity.user.id,
            frozenset({USER_VIEW, USER_MANAGE}),
            is_truncated=True,
        )
    elif case == "expired":
        headers = _signed_headers(
            identity.user.id,
            frozenset({USER_VIEW, USER_MANAGE}),
            expires_at=int((NOW - timedelta(seconds=1)).timestamp()),
        )
    else:
        headers = _signed_headers(
            identity.user.id,
            frozenset({USER_VIEW, USER_MANAGE}),
            secret="wrong-secret-0123456789abcdef0123456789",
        )

    request = _make_request(headers)
    session = cast("AsyncSession", object())

    await require_codes(USER_VIEW)(
        request, container, identity.user.id, session
    )
    with pytest.raises(PermissionRequired):
        await require_codes(USER_MANAGE)(
            request, container, identity.user.id, session
        )
    await require_detached(USER_VIEW)(request, container, identity.user.id)
    with pytest.raises(PermissionRequired):
        await require_detached(USER_MANAGE)(
            request, container, identity.user.id
        )

    assert lookups == [identity.user.id] * 4
    assert database.opened_total == 2
    assert database.open_count == 0


async def test_serialized_operation_locks_and_loads_only_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证串行写操作依赖仅执行一次锁内加载并挂载完整权限元数据。

    Args: monkeypatch。
    """
    database = _CountingDatabase()
    container = _make_container(database)
    identity = _make_identity(codes=frozenset({USER_MANAGE}))
    lock_calls: list[tuple[uuid.UUID, tuple[str, ...]]] = []

    async def fake_lock(
        _session: AsyncSession, uid: uuid.UUID, *codes: str
    ) -> Identity:
        """记录锁内复核调用并返回操作者身份。

        Args: _session, uid, codes。
        """
        lock_calls.append((uid, codes))
        return identity

    async def fail_pre_load(
        _session: AsyncSession, _uid: uuid.UUID
    ) -> Identity | None:
        """若触发锁前查库则立即失败。

        Args: _session, _uid。
        """
        raise AssertionError("串行写依赖不应在锁前预查身份")

    monkeypatch.setattr(
        "auth_server.apps.auth.deps.lock_operator_for_write", fake_lock
    )
    monkeypatch.setattr(
        "auth_server.apps.auth.deps.load_identity_by_id", fail_pre_load
    )

    dep = require_serialized_operation(USER_MANAGE)
    assert getattr(dep, REQUIRED_CODES_ATTR) == frozenset({USER_MANAGE})
    assert getattr(dep, REQUIRED_MODE_ATTR) == "all"
    assert getattr(dep, SERIALIZED_LOCK_ATTR) is True

    request = _make_request()
    session = cast("AsyncSession", object())
    op = await dep(request, container, identity.user.id, session)
    assert op.operator is identity
    assert op.operator_id == identity.user.id
    assert op.source_ip == "10.0.0.8"
    assert lock_calls == [(identity.user.id, (USER_MANAGE,))]


async def test_get_identity_get_operation_and_require_preserve_contract(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证传统身份、操作上下文与权限依赖保持既有行为契约。

    Args: monkeypatch。
    """
    container = _make_container(_CountingDatabase())
    active = _make_identity(codes=frozenset({USER_VIEW}))
    disabled = _make_identity(is_active=False)
    session = cast("AsyncSession", object())

    async def load_active(_s: AsyncSession, _uid: uuid.UUID) -> Identity | None:
        """返回启用中身份。Args: _s, _uid。"""
        return active

    monkeypatch.setattr(
        "auth_server.apps.auth.deps.load_identity_by_id", load_active
    )
    loaded = await get_identity(active.user.id, session)
    assert loaded is active
    op = await get_operation(_make_request(), loaded, container)
    assert op.operator is active
    assert op.source_ip == "10.0.0.8"
    assert await require(USER_VIEW)(loaded) is active
    with pytest.raises(PermissionRequired):
        await require(USER_MANAGE)(loaded)

    async def load_disabled(
        _s: AsyncSession, _uid: uuid.UUID
    ) -> Identity | None:
        """返回已停用身份。Args: _s, _uid。"""
        return disabled

    monkeypatch.setattr(
        "auth_server.apps.auth.deps.load_identity_by_id", load_disabled
    )
    with pytest.raises(AccountDisabled):
        await get_identity(disabled.user.id, session)

    async def load_missing(
        _s: AsyncSession, _uid: uuid.UUID
    ) -> Identity | None:
        """模拟账号不存在。Args: _s, _uid。"""
        return None

    monkeypatch.setattr(
        "auth_server.apps.auth.deps.load_identity_by_id", load_missing
    )
    with pytest.raises(TokenInvalid):
        await get_identity(uuid.uuid4(), session)


async def test_detached_active_user_and_detached_operation_boundaries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证轻量活跃用户依赖与零查库分离操作上下文的边界行为。

    Args: monkeypatch。
    """
    database = _CountingDatabase()
    container = _make_container(database)
    active_user = _make_identity().user
    disabled_user = _make_identity(is_active=False).user

    detached_op = await get_detached_operation(
        _make_request(), container, active_user.id
    )
    assert detached_op.operator_id == active_user.id
    assert detached_op.source_ip == "10.0.0.8"
    assert database.opened_total == 0

    async def get_missing(_s: AsyncSession, _uid: uuid.UUID) -> User | None:
        """模拟账号不存在。Args: _s, _uid。"""
        return None

    monkeypatch.setattr(user_crud, "get", get_missing)
    with pytest.raises(TokenInvalid):
        await get_detached_active_user(container, active_user.id)

    async def get_disabled(_s: AsyncSession, _uid: uuid.UUID) -> User | None:
        """返回停用账号。Args: _s, _uid。"""
        return disabled_user

    monkeypatch.setattr(user_crud, "get", get_disabled)
    with pytest.raises(AccountDisabled):
        await get_detached_active_user(container, disabled_user.id)

    async def get_active(_s: AsyncSession, _uid: uuid.UUID) -> User | None:
        """返回启用账号。Args: _s, _uid。"""
        return active_user

    monkeypatch.setattr(user_crud, "get", get_active)
    loaded = await get_detached_active_user(container, active_user.id)
    assert loaded.user_id == active_user.id
    assert loaded.hashed_password == active_user.hashed_password
    assert database.open_count == 0


async def test_embed_exchange_route_rejects_missing_bearer_only_once() -> None:
    """验证嵌入会话交换路由在缺失 Bearer 凭据时立即返回 401。"""
    container = _make_container(_CountingDatabase())
    with pytest.raises(TokenInvalid, match="API 密钥无效或已失效"):
        await sessions_api.create_session_from_api_key(
            container=container, authorization=None
        )


async def test_http_management_routes_enforce_dual_check_end_to_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证真实 HTTP 管理路由拒绝密钥与嵌入会话并支持双验零查库与直连回退。

    Args: monkeypatch。
    """
    database = _CountingDatabase()
    container = _make_container(database)
    identity = _make_identity(
        codes=frozenset({USER_VIEW, USER_MANAGE, USER_GRANT})
    )
    identity_lookups = 0

    async def load_from_db(
        _session: AsyncSession, _uid: uuid.UUID
    ) -> Identity | None:
        """记录回退查库次数并返回测试身份。Args: _session, _uid。"""
        nonlocal identity_lookups
        identity_lookups += 1
        return identity

    async def fake_list_users(
        _session: AsyncSession, **_kwargs: object
    ) -> Page[UserListItemOut]:
        """返回空用户分页响应。Args: _session, _kwargs。"""
        return Page[UserListItemOut](items=[], page=1, size=20, total=0)

    monkeypatch.setattr(
        "auth_server.apps.auth.deps.load_identity_by_id", load_from_db
    )
    monkeypatch.setattr(user_service, "list_users", fake_list_users)

    app = create_app(
        title="Auth Deps Security Test",
        prefix=API_PREFIX,
        routers=(users_api.router,),
    )
    app.dependency_overrides[get_container] = lambda: container

    signed = {
        key.decode("ascii"): value.decode("ascii")
        for key, value in _signed_headers(
            identity.user.id,
            frozenset({USER_VIEW, USER_MANAGE, USER_GRANT}),
        )
    }
    valid_jwt = container.tokens.issue_pair(
        identity.user.id, now=utcnow()
    ).access_token
    embed_jwt = container.tokens.issue_embed_access(
        identity.user.id, now=utcnow()
    ).access_token

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://auth-test"
    ) as client:
        forged_no_jwt = await client.get(f"{API_PREFIX}/users", headers=signed)
        api_key_with_sig = await client.get(
            f"{API_PREFIX}/users",
            headers={**signed, "Authorization": "Bearer dtk_abcd1234_secret"},
        )
        embed_with_sig = await client.get(
            f"{API_PREFIX}/users",
            headers={**signed, "Authorization": f"Bearer {embed_jwt}"},
        )
        fast_read = await client.get(
            f"{API_PREFIX}/users",
            headers={**signed, "Authorization": f"Bearer {valid_jwt}"},
        )
        assert identity_lookups == 0

        direct_read = await client.get(
            f"{API_PREFIX}/users",
            headers={"Authorization": f"Bearer {valid_jwt}"},
        )
        assert identity_lookups == 1

    assert forged_no_jwt.status_code == 401
    assert api_key_with_sig.status_code == 401
    assert embed_with_sig.status_code == 401
    assert fast_read.status_code == 200
    assert direct_read.status_code == 200

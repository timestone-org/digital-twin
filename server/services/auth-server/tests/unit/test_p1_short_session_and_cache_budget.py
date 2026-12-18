"""P1 认证短事务与 API 密钥缓存超时预算回归（BUG-015）。"""

from __future__ import annotations

import asyncio
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import cast

import pytest
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from auth_server.apps.auth.api import api_keys, internal, sessions, users
from auth_server.apps.auth.crud import api_key_crud, role_crud, user_crud
from auth_server.apps.auth.deps import (
    _request_transaction,
    get_detached_identity,
    get_detached_operation,
    require_detached,
)
from auth_server.apps.auth.errors import (
    CurrentPasswordIncorrect,
    PermissionRequired,
    TokenInvalid,
)
from auth_server.apps.auth.models import ApiKey, Role, User
from auth_server.apps.auth.schemas import (
    ApiKeyCreateIn,
    ChangePasswordIn,
    RegistrationIn,
    ResetPasswordIn,
    UserCreateIn,
)
from auth_server.apps.auth.services import (
    api_key_service as api_key_module,
)
from auth_server.apps.auth.services import (
    auth_service as auth_module,
)
from auth_server.apps.auth.services import (
    user_service,
)
from auth_server.apps.auth.services import (
    verify_service as verify_module,
)
from auth_server.apps.auth.services.api_key_service import (
    ApiKeyService,
    mint_key,
)
from auth_server.apps.auth.services.auth_service import AuthService
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.apps.auth.services.identity import Identity, Operation
from auth_server.apps.auth.services.matching import RuleView
from auth_server.apps.auth.services.route_rule_service import RouteRuleCache
from auth_server.apps.auth.services.token_service import TokenService
from auth_server.apps.auth.services.verify_service import VerifyService
from auth_server.container import Container
from lib.auth import JwtCodec, PasswordHasher
from lib.cache import Cache, CacheLike
from lib.ratelimit import FixedWindowLimiter
from lib.testing import FrozenClock, InMemoryCache
from lib.utils.timeutils import utcnow

NOW = datetime(2026, 12, 18, 8, 0, tzinfo=UTC)
HASHER = PasswordHasher()


class _TrackedSessions:
    """记录任一时刻是否仍持有未释放的数据库会话。"""

    def __init__(self) -> None:
        self.open_count = 0
        self.opened_total = 0

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        self.open_count += 1
        self.opened_total += 1
        try:
            yield cast("AsyncSession", _DummySession())
        finally:
            self.open_count -= 1


class _DummySession:
    def add(self, item: object) -> None:
        if isinstance(item, ApiKey):
            item.id = item.id or uuid.uuid4()
            item.created_at = item.created_at or NOW

    async def flush(self) -> None:
        return None


class _StallingCache:
    """模拟 Redis 黑洞挂死：读写都超过 Nginx 500ms 预算。"""

    def __init__(self, *, delay_s: float = 0.4) -> None:
        self.delay_s = delay_s
        self.get_calls = 0
        self.set_calls = 0
        self.delete_calls = 0

    async def get_json(self, key: str) -> object:
        del key
        self.get_calls += 1
        await asyncio.sleep(self.delay_s)
        return None

    async def set_json(
        self, key: str, value: object, *, ttl_s: int | None = None
    ) -> None:
        del key, value, ttl_s
        self.set_calls += 1
        await asyncio.sleep(self.delay_s)

    async def delete(self, *keys: str) -> int:
        del keys
        self.delete_calls += 1
        await asyncio.sleep(self.delay_s)
        return 0


class _FastTrackingCache(InMemoryCache):
    def __init__(self, tracker: _TrackedSessions) -> None:
        super().__init__()
        self.tracker = tracker
        self.open_during_io: list[int] = []

    async def get_json(self, key: str) -> object:
        self.open_during_io.append(self.tracker.open_count)
        return await super().get_json(key)

    async def set_json(
        self, key: str, value: object, *, ttl_s: int | None = None
    ) -> None:
        self.open_during_io.append(self.tracker.open_count)
        await super().set_json(key, value, ttl_s=ttl_s)


def _uses_request_transaction(dependant: object) -> bool:
    stack = [dependant]
    while stack:
        current = stack.pop()
        if getattr(current, "call", None) is _request_transaction:
            return True
        stack.extend(getattr(current, "dependencies", ()))
    return False


def _token_service() -> TokenService:
    return TokenService(
        codec=JwtCodec(
            signing_key="a" * 32,
            verification_keys=("a" * 32,),
            issuer="auth-server",
        ),
        cache=cast("Cache", InMemoryCache()),
        access_ttl_s=900,
        refresh_ttl_s=3600,
    )


def _make_actor() -> tuple[Role, User, Identity, Operation]:
    role = Role(id=uuid.uuid4(), name="viewer", description="", is_builtin=True)
    actor = User(
        id=uuid.uuid4(),
        username="admin",
        email="admin@example.com",
        hashed_password=HASHER.hash("OldPass123!"),
        role_id=role.id,
        is_active=True,
    )
    actor.role = role
    actor.created_at = NOW
    actor.updated_at = NOW
    identity = Identity(
        actor,
        frozenset({"user:manage", "user:grant"}),
        frozenset(),
        frozenset({"user:manage", "user:grant"}),
    )
    return (
        role,
        actor,
        identity,
        Operation(operator=identity, source_ip="127.0.0.1"),
    )


def _stub_write_crud(
    monkeypatch: pytest.MonkeyPatch,
    role: Role,
    actor: User,
    actor_identity: Identity,
) -> None:
    async def lock_op(
        _s: AsyncSession, _uid: uuid.UUID, *_codes: str
    ) -> Identity:
        return actor_identity

    async def get_role(_s: AsyncSession, _rid: object) -> Role:
        return role

    async def role_codes(_s: AsyncSession, _rid: uuid.UUID) -> frozenset[str]:
        return frozenset()

    async def load_id(_s: AsyncSession, user: User) -> Identity:
        user.id = user.id or uuid.uuid4()
        user.role = role
        user.created_at = NOW
        user.updated_at = NOW
        return Identity(user, frozenset(), frozenset(), frozenset())

    async def load_by_id(_s: AsyncSession, _uid: uuid.UUID) -> Identity:
        return actor_identity

    async def get_user(_s: AsyncSession, _uid: uuid.UUID) -> User:
        return actor

    async def rotate(_s: AsyncSession, _user: User, _hashed: str) -> bool:
        return True

    monkeypatch.setattr(user_service, "lock_operator_for_write", lock_op)
    monkeypatch.setattr(api_key_module, "lock_operator_for_write", lock_op)
    monkeypatch.setattr(role_crud, "get", get_role)
    monkeypatch.setattr(role_crud, "get_by_name", get_role)
    monkeypatch.setattr(role_crud, "codes_of", role_codes)
    monkeypatch.setattr(user_service, "load_identity", load_id)
    monkeypatch.setattr(auth_module, "load_identity", load_id)
    monkeypatch.setattr(user_crud, "get", get_user)
    monkeypatch.setattr(user_crud, "get_with_role", get_user)
    monkeypatch.setattr(user_crud, "rotate_password", rotate)
    monkeypatch.setattr(api_key_module, "load_identity_by_id", load_by_id)


def test_argon2_and_verify_routes_do_not_pin_request_transaction() -> None:
    """BUG-015: 7 个含 argon2/Redis 热路径端点均不得绑定请求级数据库事务。"""
    targets = {
        "verify",
        "create_session_from_api_key",
        "register",
        "change_my_password",
        "create_user",
        "reset_password",
        "issue_api_key",
    }
    found: dict[str, bool] = {}
    for router in (
        internal.router,
        sessions.router,
        users.router,
        api_keys.router,
    ):
        for route in router.routes:
            if (
                isinstance(route, APIRoute)
                and route.endpoint.__name__ in targets
            ):
                found[route.endpoint.__name__] = _uses_request_transaction(
                    route.dependant
                )
    assert set(found) == targets
    assert all(not pinned for pinned in found.values()), found


async def test_api_key_cache_stall_bounds_timeout_and_skips_second_stall() -> (
    None
):
    """BUG-015: Redis 挂死时在 0.05s 内降级，且跳过 _remember 避免二次阻塞。"""
    cache = _StallingCache(delay_s=0.4)
    service = ApiKeyService(
        hasher=BoundedHasher(HASHER, max_concurrency=2, name="test"),
        cache=cast("CacheLike", cache),
        clock=FrozenClock(NOW),
        verify_cache_ttl_s=60,
        touch_interval_s=60,
        verify_cache_timeout_s=0.05,
    )
    minted = mint_key()
    row = ApiKey(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        name="k",
        prefix=minted.prefix,
        hashed_secret=HASHER.hash(minted.secret),
    )

    started = time.monotonic()
    await service._assert_secret(  # pyright: ignore[reportPrivateUsage]  # 单测直接验超时预算
        row, secret=minted.secret, raw=minted.plaintext
    )
    elapsed = time.monotonic() - started
    assert elapsed < 0.35
    assert cache.get_calls == 1
    assert cache.set_calls == 0

    await service._remember(  # pyright: ignore[reportPrivateUsage]  # 单测直接验写缓存有界
        row.id, "digest"
    )
    await service._forget(  # pyright: ignore[reportPrivateUsage]  # 单测直接验删缓存有界
        row.id
    )
    assert cache.set_calls == 1
    assert cache.delete_calls == 1


def _verify_service_for_test(
    monkeypatch: pytest.MonkeyPatch,
    cache: CacheLike,
    key_row: ApiKey,
    identity: Identity,
) -> VerifyService:
    async def get_by_prefix(_s: AsyncSession, _prefix: str) -> ApiKey:
        return key_row

    async def get_by_id(_s: AsyncSession, _key_id: uuid.UUID) -> ApiKey:
        return key_row

    async def load_id(_s: AsyncSession, _uid: uuid.UUID) -> Identity:
        return identity

    async def rules_of(_s: AsyncSession) -> tuple[RuleView, ...]:
        return (
            RuleView(
                path_pattern="/api/v1/platform/*",
                http_method="GET",
                permission_codes=frozenset({"user:manage"}),
                match_mode="all",
                priority=100,
            ),
        )

    monkeypatch.setattr(api_key_crud, "get_by_prefix", get_by_prefix)
    monkeypatch.setattr(api_key_crud, "get", get_by_id)
    monkeypatch.setattr(verify_module, "load_identity_by_id", load_id)
    rules_cache = RouteRuleCache(clock=FrozenClock(NOW))
    monkeypatch.setattr(rules_cache, "rules", rules_of)
    return VerifyService(
        tokens=_token_service(),
        api_keys=ApiKeyService(
            hasher=BoundedHasher(HASHER, max_concurrency=2, name="api-key"),
            cache=cache,
            clock=FrozenClock(NOW),
            verify_cache_ttl_s=60,
            touch_interval_s=60,
            verify_cache_timeout_s=0.12,
        ),
        rules=rules_cache,
        signing_secret="b" * 32,
        header_ttl_s=60,
        clock=FrozenClock(NOW),
    )


async def test_verify_releases_session_before_redis_and_argon2(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-015: /verify API Key 路径在 Redis 与 argon2 期间不持有数据库会话。"""
    tracker = _TrackedSessions()
    cache = _FastTrackingCache(tracker)
    minted = mint_key()
    _role, user, identity, _op = _make_actor()
    key_row = ApiKey(
        id=uuid.uuid4(),
        user_id=user.id,
        name="svc",
        prefix=minted.prefix,
        hashed_secret=HASHER.hash(minted.secret),
        last_used_at=NOW - timedelta(minutes=5),
    )
    open_during_verify: list[int] = []
    real_verify = BoundedHasher.verify

    async def tracked_verify(
        self: BoundedHasher, plain: str, hashed: str
    ) -> bool:
        open_during_verify.append(tracker.open_count)
        return await real_verify(self, plain, hashed)

    monkeypatch.setattr(BoundedHasher, "verify", tracked_verify)
    verify_svc = _verify_service_for_test(monkeypatch, cache, key_row, identity)

    headers = await verify_svc.verify(
        tracker.session,
        authorization=f"Bearer {minted.plaintext}",
        path="/api/v1/platform/items",
        method="GET",
    )
    assert headers["X-Auth-User-Id"] == str(user.id)
    assert key_row.last_used_at == NOW
    assert open_during_verify == [0]
    assert cache.open_during_io == [0, 0]
    assert tracker.open_count == 0
    assert tracker.opened_total == 2

    with pytest.raises(TokenInvalid):
        await verify_svc.verify(
            tracker.session,
            authorization=None,
            path="/api/v1/platform/items",
            method="GET",
        )
    with pytest.raises(TokenInvalid):
        await verify_svc.api_keys.verify_detached(tracker.session, "dtk_bad")
    key_row.revoked_at = NOW - timedelta(seconds=1)
    with pytest.raises(TokenInvalid):
        await verify_svc.api_keys.verify_detached(
            tracker.session, minted.plaintext
        )
    key_row.revoked_at = None
    assert tracker.opened_total == 3


def _track_argon2(
    monkeypatch: pytest.MonkeyPatch, tracker: _TrackedSessions
) -> list[int]:
    open_during_argon2: list[int] = []
    real_hash, real_verify = BoundedHasher.hash, BoundedHasher.verify

    async def tracked_hash(self: BoundedHasher, plain: str) -> str:
        open_during_argon2.append(tracker.open_count)
        return await real_hash(self, plain)

    async def tracked_verify(
        self: BoundedHasher, plain: str, hashed: str
    ) -> bool:
        open_during_argon2.append(tracker.open_count)
        return await real_verify(self, plain, hashed)

    monkeypatch.setattr(BoundedHasher, "hash", tracked_hash)
    monkeypatch.setattr(BoundedHasher, "verify", tracked_verify)
    return open_during_argon2


async def test_user_and_api_key_writes_hash_outside_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-015: 建号、重置密码与签发密钥在 argon2 期间均不持会话。"""
    tracker = _TrackedSessions()
    hasher = BoundedHasher(HASHER, max_concurrency=2, name="pwd")
    open_during_argon2 = _track_argon2(monkeypatch, tracker)
    role, actor, actor_identity, operation = _make_actor()
    _stub_write_crud(monkeypatch, role, actor, actor_identity)

    await user_service.create_user_with_sessions(
        tracker.session,
        operation,
        payload=UserCreateIn(
            username="newu",
            email="newu@example.com",
            password="NewPassword123!",
            role_id=role.id,
        ),
        hasher=hasher,
    )
    await user_service.reset_password_with_sessions(
        tracker.session,
        operation,
        user_id=actor.id,
        payload=ResetPasswordIn(new_password="ResetPassword123!"),
        hasher=hasher,
    )
    api_key_svc = ApiKeyService(
        hasher=hasher,
        cache=InMemoryCache(),
        clock=FrozenClock(NOW),
        verify_cache_ttl_s=60,
        touch_interval_s=60,
    )
    issued = await api_key_svc.issue_with_sessions(
        tracker.session,
        operation,
        payload=ApiKeyCreateIn(
            name="k1", user_id=actor.id, expires_in_days=None
        ),
    )
    assert issued.secret.startswith("dtk_")
    assert open_during_argon2 == [0, 0, 0]
    assert tracker.open_count == 0


async def test_register_and_change_password_hash_outside_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-015: 自助注册与自助改密在 argon2 期间均不持会话。"""
    tracker = _TrackedSessions()
    hasher = BoundedHasher(HASHER, max_concurrency=2, name="pwd")
    open_during_argon2 = _track_argon2(monkeypatch, tracker)
    role, actor, actor_identity, _operation = _make_actor()
    _stub_write_crud(monkeypatch, role, actor, actor_identity)

    api_key_svc = ApiKeyService(
        hasher=hasher,
        cache=InMemoryCache(),
        clock=FrozenClock(NOW),
        verify_cache_ttl_s=60,
        touch_interval_s=60,
    )
    limiter = FixedWindowLimiter(
        cache=cast("Cache", InMemoryCache()),
        namespace="p1",
        limit=10,
        window_s=60,
    )
    auth_svc = AuthService(
        tokens=_token_service(),
        api_keys=api_key_svc,
        hasher=hasher,
        login_limiter=limiter,
        account_login_limiter=replace(limiter, namespace="p1-acct"),
        signup_limiter=replace(limiter, namespace="p1-signup"),
        signup_enabled=True,
        signup_default_role="viewer",
        clock=FrozenClock(NOW),
    )
    await auth_svc.register(
        tracker.session,
        payload=RegistrationIn(
            username="regu",
            email="regu@example.com",
            password="RegPassword123!",
        ),
    )
    await auth_svc.change_password_with_sessions(
        tracker.session,
        user_id=actor.id,
        current_hashed_password=actor.hashed_password,
        payload=ChangePasswordIn(
            current_password="OldPass123!", new_password="BrandNewPassword123!"
        ),
    )
    with pytest.raises(CurrentPasswordIncorrect):
        await auth_svc.change_password_with_sessions(
            tracker.session,
            user_id=actor.id,
            current_hashed_password=actor.hashed_password,
            payload=ChangePasswordIn(
                current_password="WrongPass!",
                new_password="BrandNewPassword123!",
            ),
        )
    # 并发场景：库里散列已在校验后变化
    stale_hash = actor.hashed_password
    actor.hashed_password = HASHER.hash("OtherPass123!")
    with pytest.raises(CurrentPasswordIncorrect):
        await auth_svc.change_password_with_sessions(
            tracker.session,
            user_id=actor.id,
            current_hashed_password=stale_hash,
            payload=ChangePasswordIn(
                current_password="OldPass123!",
                new_password="BrandNewPassword123!",
            ),
        )
    assert open_during_argon2 == [0, 0, 0, 0, 0, 0]
    assert tracker.open_count == 0


async def test_detached_deps_release_session_immediately(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-015: detached 身份/操作/权限依赖在读取完毕后立即释放会话。"""
    tracker = _TrackedSessions()
    _role, actor, identity, _op = _make_actor()
    tokens = _token_service()
    pair = tokens.issue_pair(actor.id, generation=uuid.uuid4(), now=utcnow())
    secret = SimpleNamespace(get_secret_value=lambda: "edge-key-" + "x" * 32)
    container = cast(
        "Container",
        SimpleNamespace(
            tokens=tokens,
            database=tracker,
            settings=SimpleNamespace(edge_service_key=secret),
        ),
    )

    async def load_id(_s: AsyncSession, _uid: uuid.UUID) -> Identity:
        return identity

    monkeypatch.setattr(
        "auth_server.apps.auth.deps.load_identity_by_id", load_id
    )
    loaded = await get_detached_identity(
        container, authorization=f"Bearer {pair.access_token}"
    )
    assert loaded.user.id == actor.id
    assert tracker.open_count == 0

    request = Request(
        {"type": "http", "headers": [], "client": ("127.0.0.1", 1)}
    )
    operation = await get_detached_operation(request, loaded, container)
    assert operation.source_ip == "127.0.0.1"

    dep = require_detached("user:manage")
    assert await dep(loaded) == loaded
    denied = require_detached("user:delete")
    with pytest.raises(PermissionRequired):
        await denied(loaded)

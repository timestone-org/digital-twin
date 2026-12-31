"""验证认证短事务边界与 API 密钥缓存超时预算契约。"""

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
    get_detached_active_user,
    get_detached_operation,
    get_management_user_id,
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

NOW = datetime(2026, 12, 18, 8, 0, tzinfo=UTC)  # 固定测试基准时间
HASHER = PasswordHasher()  # 共享口令散列器


class _TrackedSessions:
    """记录任一时刻活跃数据库会话数量的测试工厂。"""

    def __init__(self) -> None:
        """初始化会话计数。"""
        self.open_count = 0
        self.opened_total = 0

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """提供计数的异步会话上下文。"""
        self.open_count += 1
        self.opened_total += 1
        try:
            yield cast("AsyncSession", _DummySession())
        finally:
            self.open_count -= 1


class _DummySession:
    """提供最小会话接口的测试替身。"""

    def add(self, item: object) -> None:
        """为新增实体补全主键与时间戳。

        Args: item。
        """
        if isinstance(item, ApiKey):
            item.id = item.id or uuid.uuid4()
            item.created_at = item.created_at or NOW
        elif isinstance(item, User):
            item.id = item.id or uuid.uuid4()
            item.created_at = item.created_at or NOW
            item.updated_at = item.updated_at or NOW

    async def flush(self) -> None:
        """模拟异步刷盘操作。"""
        return None  # noqa: RET501


class _StallingCache:
    """模拟读写超时的测试缓存。"""

    def __init__(self, *, delay_s: float = 0.4) -> None:
        """初始化模拟延迟与调用计数。

        Args: delay_s。
        """
        self.delay_s = delay_s
        self.get_calls = 0
        self.set_calls = 0
        self.delete_calls = 0

    async def get_json(self, key: str) -> object:
        """模拟带延迟的缓存读取。

        Args: key。
        """
        del key
        self.get_calls += 1
        await asyncio.sleep(self.delay_s)
        return None

    async def set_json(
        self, key: str, value: object, *, ttl_s: int | None = None
    ) -> None:
        """模拟带延迟的缓存写入。

        Args: key, value, ttl_s。
        """
        del key, value, ttl_s
        self.set_calls += 1
        await asyncio.sleep(self.delay_s)

    async def delete(self, *keys: str) -> int:
        """模拟带延迟的缓存删除。

        Args: keys。
        """
        del keys
        self.delete_calls += 1
        await asyncio.sleep(self.delay_s)
        return 0


class _FastTrackingCache(InMemoryCache):
    """记录缓存读写期间活跃数据库会话数的内存缓存。"""

    def __init__(self, tracker: _TrackedSessions) -> None:
        """初始化会话跟踪器与观测记录列表。

        Args: tracker。
        """
        super().__init__()
        self.tracker = tracker
        self.open_during_io: list[int] = []

    async def get_json(self, key: str) -> object:
        """记录读缓存时的会话数并返回缓存值。

        Args: key。
        """
        self.open_during_io.append(self.tracker.open_count)
        return await super().get_json(key)

    async def set_json(
        self, key: str, value: object, *, ttl_s: int | None = None
    ) -> None:
        """记录写缓存时的会话数并存储缓存值。

        Args: key, value, ttl_s。
        """
        self.open_during_io.append(self.tracker.open_count)
        await super().set_json(key, value, ttl_s=ttl_s)


def _uses_request_transaction(dependant: object) -> bool:
    """判断依赖树中是否包含请求级数据库事务依赖。

    Args: dependant。
    """
    stack = [dependant]
    while stack:
        current = stack.pop()
        if getattr(current, "call", None) is _request_transaction:
            return True
        stack.extend(getattr(current, "dependencies", ()))
    return False


def _token_service() -> TokenService:
    """构造测试用令牌服务。"""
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
    """构造测试用角色、操作者账号、身份与操作上下文。"""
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
    """替换写路径依赖的数据库查询与锁操作。

    Args: monkeypatch, role, actor, actor_identity。
    """

    async def lock_op(
        _s: AsyncSession, _uid: uuid.UUID, *_codes: str
    ) -> Identity:
        """返回预设操作者身份。

        Args: _s, _uid, _codes。
        """
        return actor_identity

    async def get_role(_s: AsyncSession, _rid: object) -> Role:
        """返回预设角色。

        Args: _s, _rid。
        """
        return role

    async def role_codes(_s: AsyncSession, _rid: uuid.UUID) -> frozenset[str]:
        """返回空权限码集合。

        Args: _s, _rid。
        """
        return frozenset()

    async def load_id(_s: AsyncSession, user: User) -> Identity:
        """补全用户字段并返回空权限身份。

        Args: _s, user。
        """
        user.id = user.id or uuid.uuid4()
        user.role = role
        user.created_at = NOW
        user.updated_at = NOW
        return Identity(user, frozenset(), frozenset(), frozenset())

    async def get_user(_s: AsyncSession, _uid: uuid.UUID) -> User:
        """返回预设用户。

        Args: _s, _uid。
        """
        return actor

    async def rotate(_s: AsyncSession, _user: User, _hashed: str) -> bool:
        """模拟口令更新成功。

        Args: _s, _user, _hashed。
        """
        return True

    async def rotate_if_matches(
        _s: AsyncSession,
        *,
        user_id: uuid.UUID,
        expected_hash: str,
        replacement: str,
    ) -> uuid.UUID | None:
        """按预期散列匹配决定是否返回新刷新代次。

        Args: _s, user_id, expected_hash, replacement。
        """
        del user_id, replacement
        if expected_hash != actor.hashed_password:
            return None
        return uuid.uuid4()

    monkeypatch.setattr(user_service, "lock_operator_for_write", lock_op)
    monkeypatch.setattr(api_key_module, "lock_operator_for_write", lock_op)
    monkeypatch.setattr(role_crud, "get", get_role)
    monkeypatch.setattr(role_crud, "get_by_name", get_role)
    monkeypatch.setattr(role_crud, "codes_of", role_codes)
    monkeypatch.setattr(auth_module, "load_identity", load_id)
    monkeypatch.setattr(user_crud, "get", get_user)
    monkeypatch.setattr(user_crud, "get_with_role", get_user)
    monkeypatch.setattr(user_crud, "rotate_password", rotate)
    monkeypatch.setattr(
        user_crud, "rotate_password_if_matches", rotate_if_matches
    )


def test_argon2_and_verify_routes_do_not_pin_request_transaction() -> None:
    """验证热路径端点均未绑定请求级数据库事务依赖。"""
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
    """验证缓存超时时限内降级且跳过二次写入。"""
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
    await service._assert_secret_hash(  # pyright: ignore[reportPrivateUsage]  # 单测直接验超时预算
        row.id, row.hashed_secret, secret=minted.secret, raw=minted.plaintext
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
    """构造测试用鉴权校验服务。

    Args: monkeypatch, cache, key_row, identity。
    """

    async def get_by_prefix(_s: AsyncSession, _prefix: str) -> ApiKey:
        """返回预设 API 密钥行。

        Args: _s, _prefix。
        """
        return key_row

    touched: list[tuple[uuid.UUID, datetime, datetime]] = []

    async def touch_if_stale(
        _s: AsyncSession,
        *,
        key_id: uuid.UUID,
        at: datetime,
        threshold: datetime,
    ) -> None:
        """记录条件更新时间参数并同步更新测试行时间戳。

        Args: _s, key_id, at, threshold。
        """
        touched.append((key_id, at, threshold))
        key_row.last_used_at = at

    async def load_id(_s: AsyncSession, _uid: uuid.UUID) -> Identity:
        """返回预设调用者身份。

        Args: _s, _uid。
        """
        return identity

    async def rules_of(_s: AsyncSession) -> tuple[RuleView, ...]:
        """返回预设路由规则元组。

        Args: _s。
        """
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
    monkeypatch.setattr(api_key_crud, "touch_if_stale", touch_if_stale)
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
    """验证密钥校验在缓存与散列期间不持有数据库会话。

    Args: monkeypatch。
    """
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
        """记录校验期间的活跃会话数并委托真实校验。

        Args: plain, hashed。
        """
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
    """拦截散列操作并记录调用时的活跃会话数。

    Args: monkeypatch, tracker。
    """
    open_during_argon2: list[int] = []
    real_hash, real_verify = BoundedHasher.hash, BoundedHasher.verify

    async def tracked_hash(self: BoundedHasher, plain: str) -> str:
        """记录散列期间的活跃会话数。

        Args: plain。
        """
        open_during_argon2.append(tracker.open_count)
        return await real_hash(self, plain)

    async def tracked_verify(
        self: BoundedHasher, plain: str, hashed: str
    ) -> bool:
        """记录校验期间的活跃会话数。

        Args: plain, hashed。
        """
        open_during_argon2.append(tracker.open_count)
        return await real_verify(self, plain, hashed)

    monkeypatch.setattr(BoundedHasher, "hash", tracked_hash)
    monkeypatch.setattr(BoundedHasher, "verify", tracked_verify)
    return open_during_argon2


async def test_user_and_api_key_writes_hash_outside_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建用户、重置密码与签发密钥在散列期间不持有数据库会话。

    Args: monkeypatch。
    """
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
    """验证自助注册与改密在散列期间不持有数据库会话。

    Args: monkeypatch。
    """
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
    """验证分离式身份与权限依赖在读取后立即释放会话。

    Args: monkeypatch。
    """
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
            verify=SimpleNamespace(clock=FrozenClock(NOW)),
            settings=SimpleNamespace(
                edge_service_key=secret,
                edge_signing_secret=secret,
            ),
        ),
    )

    async def load_id(_s: AsyncSession, _uid: uuid.UUID) -> Identity:
        """返回预设操作者身份。

        Args: _s, _uid。
        """
        return identity

    async def get_user(_s: AsyncSession, _uid: uuid.UUID) -> User:
        """返回预设操作者用户记录。

        Args: _s, _uid。
        """
        return actor

    monkeypatch.setattr(
        "auth_server.apps.auth.deps.load_identity_by_id", load_id
    )
    monkeypatch.setattr(user_crud, "get", get_user)
    user_id = await get_management_user_id(
        container, authorization=f"Bearer {pair.access_token}"
    )
    assert user_id == actor.id
    loaded = await get_detached_active_user(container, user_id)
    assert loaded.user_id == actor.id
    assert loaded.hashed_password == actor.hashed_password
    assert tracker.open_count == 0

    request = Request(
        {"type": "http", "headers": [], "client": ("127.0.0.1", 1)}
    )
    operation = await get_detached_operation(request, container, actor.id)
    assert operation.operator_id == actor.id
    assert operation.source_ip == "127.0.0.1"

    dep = require_detached("user:manage")
    await dep(request, container, actor.id)
    assert tracker.open_count == 0
    denied = require_detached("user:delete")
    with pytest.raises(PermissionRequired):
        await denied(request, container, actor.id)
    assert tracker.open_count == 0

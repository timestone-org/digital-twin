"""补齐 AuthService 注册/刷新/嵌入/并发重散列与 app 启动自检的边界单测。"""

from __future__ import annotations

import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import datetime
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.app import _selfcheck
from auth_server.apps.auth.crud import role_crud, user_crud
from auth_server.apps.auth.crud.user import LoginCredentials
from auth_server.apps.auth.errors import (
    AccountDisabled,
    InvalidCredentials,
    TokenInvalid,
)
from auth_server.apps.auth.models import Role, User
from auth_server.apps.auth.schemas import MeUpdateIn, RegistrationIn
from auth_server.apps.auth.services import auth_service as auth_module
from auth_server.apps.auth.services.api_key_service import (
    ApiKeyService,
    SessionFactory,
    VerifiedApiKey,
)
from auth_server.apps.auth.services.auth_service import AuthService
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.apps.auth.services.identity import Identity
from auth_server.apps.auth.services.token_service import (
    RefreshGrant,
    TokenService,
)
from auth_server.container import Container
from lib.auth import PasswordHasher
from lib.cache import Cache
from lib.errors import Conflict, InfraError, RateLimited
from lib.ratelimit import FixedWindowLimiter
from lib.testing import InMemoryCache
from lib.utils.timeutils import utcnow

HASHER = PasswordHasher()
USER_ID = uuid.UUID("00000000-0000-4000-8000-000000000010")
OTHER_ID = uuid.UUID("00000000-0000-4000-8000-000000000011")
GEN_ID = uuid.UUID("00000000-0000-4000-8000-000000000099")


class _StubTokens:
    def __init__(self, grant: RefreshGrant) -> None:
        self._grant = grant

    async def consume_refresh_grant(
        self, _token: str, *, now: datetime
    ) -> RefreshGrant:
        del now
        return self._grant


class _StubApiKeys:
    async def authenticate(
        self, _session: AsyncSession, _key: str
    ) -> uuid.UUID:
        return USER_ID

    async def verify_detached(
        self, _sessions: SessionFactory, _key: str
    ) -> VerifiedApiKey:
        return VerifiedApiKey(
            key_id=USER_ID,
            user_id=USER_ID,
            should_touch=False,
            verified_at=utcnow(),
        )

    async def touch_verified(
        self, _session: AsyncSession, _verified: VerifiedApiKey
    ) -> None:
        return None


def _sessions(*, is_conflict: bool = False) -> SessionFactory:
    @asynccontextmanager
    async def factory() -> AsyncIterator[AsyncSession]:
        yield cast("AsyncSession", _FakeSession(is_conflict=is_conflict))

    return factory


class _FakeSession:
    def __init__(self, *, is_conflict: bool = False) -> None:
        self.added: list[object] = []
        self._is_conflict = is_conflict

    def add(self, item: object) -> None:
        self.added.append(item)

    async def flush(self) -> None:
        if self._is_conflict:
            raise IntegrityError("INSERT auth_users", None, Exception("dup"))


def _service(*, signup_enabled: bool = True) -> AuthService:
    limiter = FixedWindowLimiter(
        cache=cast("Cache", InMemoryCache()),
        namespace="edge",
        limit=5,
        window_s=60,
    )
    grant = RefreshGrant(user_id=USER_ID, generation=str(GEN_ID))
    return AuthService(
        tokens=cast("TokenService", _StubTokens(grant)),
        api_keys=cast("ApiKeyService", _StubApiKeys()),
        hasher=BoundedHasher(HASHER, max_concurrency=2, name="edge"),
        login_limiter=limiter,
        account_login_limiter=replace(limiter, namespace="edge-acct"),
        signup_limiter=replace(limiter, namespace="edge-signup"),
        signup_enabled=signup_enabled,
        signup_default_role="viewer",
        clock=utcnow,
    )


def _user(*, is_active: bool = True, user_id: uuid.UUID = USER_ID) -> User:
    return User(
        id=user_id,
        username="bob",
        email="bob@example.com",
        hashed_password=HASHER.hash("secret-pass"),
        full_name="Bob",
        is_active=is_active,
        refresh_generation=GEN_ID,
    )


async def test_refresh_and_embed_reject_missing_or_disabled_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = _service()
    session = cast("AsyncSession", _FakeSession())

    async def missing_identity(
        _s: AsyncSession, _uid: uuid.UUID
    ) -> Identity | None:
        return None

    monkeypatch.setattr(auth_module, "load_identity_by_id", missing_identity)
    with pytest.raises(TokenInvalid):
        await service.refresh(session, refresh_token="tok")
    with pytest.raises(TokenInvalid):
        await service.create_embed_session(_sessions(), api_key="k")

    disabled = _user(is_active=False)

    async def disabled_identity(_s: AsyncSession, _uid: uuid.UUID) -> Identity:
        return Identity(disabled, frozenset(), frozenset(), frozenset())

    monkeypatch.setattr(auth_module, "load_identity_by_id", disabled_identity)
    with pytest.raises(AccountDisabled):
        await service.refresh(session, refresh_token="tok")


async def test_register_handles_missing_role_conflict_and_success(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = _service(signup_enabled=True)
    payload = RegistrationIn(
        username="newuser",
        email="new@example.com",
        password="Password123!",
        full_name="New User",
    )

    async def no_role(_s: AsyncSession, _name: str) -> Role | None:
        return None

    monkeypatch.setattr(role_crud, "get_by_name", no_role)
    with pytest.raises(InfraError):
        await service.register(_sessions(), payload=payload)

    role = Role(id=uuid.uuid4(), name="viewer", description="", is_builtin=True)

    async def found_role(_s: AsyncSession, _name: str) -> Role:
        return role

    async def identity_of(_s: AsyncSession, user: User) -> Identity:
        user.id = USER_ID
        user.role = role
        user.created_at = utcnow()
        user.updated_at = utcnow()
        return Identity(user, frozenset({"viewer"}), frozenset(), frozenset())

    monkeypatch.setattr(role_crud, "get_by_name", found_role)
    monkeypatch.setattr(auth_module, "load_identity", identity_of)

    with pytest.raises(Conflict):
        await service.register(
            _sessions(is_conflict=True),
            payload=payload,
        )

    detail = await service.register(_sessions(), payload=payload)
    assert detail.username == "newuser"


async def test_register_rate_limits_by_source_ip_across_usernames(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = _service(signup_enabled=True)
    role = Role(id=uuid.uuid4(), name="viewer", description="", is_builtin=True)

    async def found_role(_s: AsyncSession, _name: str) -> Role:
        return role

    async def identity_of(_s: AsyncSession, user: User) -> Identity:
        user.id = uuid.uuid4()
        user.role = role
        user.created_at = utcnow()
        user.updated_at = utcnow()
        return Identity(user, frozenset({"viewer"}), frozenset(), frozenset())

    monkeypatch.setattr(role_crud, "get_by_name", found_role)
    monkeypatch.setattr(auth_module, "load_identity", identity_of)

    for index in range(5):
        await service.register(
            _sessions(),
            payload=RegistrationIn(
                username=f"spammer_{index}",
                email=f"spammer_{index}@example.com",
                password="Password123!",
                full_name="Spammer",
            ),
            source_ip="203.0.113.10",
        )
    # 同一来源 IP 更换新用户名在第 6 次应被限流拒绝
    with pytest.raises(RateLimited):
        await service.register(
            _sessions(),
            payload=RegistrationIn(
                username="spammer_6",
                email="spammer_6@example.com",
                password="Password123!",
                full_name="Spammer",
            ),
            source_ip="203.0.113.10",
        )
    # 不同来源 IP 不受影响
    other = await service.register(
        _sessions(),
        payload=RegistrationIn(
            username="legit_user",
            email="legit@example.com",
            password="Password123!",
            full_name="Legit",
        ),
        source_ip="203.0.113.11",
    )
    assert other.username == "legit_user"


async def test_update_me_and_concurrent_rehash_edge_branches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = _service()
    me = _user()
    other = _user(user_id=OTHER_ID)

    async def taken(_s: AsyncSession, _email: str) -> User:
        return other

    monkeypatch.setattr(user_crud, "get_by_login", taken)
    with pytest.raises(Conflict):
        await service.update_me(
            cast("AsyncSession", _FakeSession()),
            user=me,
            payload=MeUpdateIn(email="other@example.com"),
        )

    @asynccontextmanager
    async def sessions() -> AsyncIterator[AsyncSession]:
        yield cast("AsyncSession", _FakeSession())

    creds = LoginCredentials.from_user(me)
    inactive = _user(is_active=False)

    async def get_inactive(_s: AsyncSession, _uid: uuid.UUID) -> User:
        return inactive

    monkeypatch.setattr(user_crud, "get", get_inactive)
    with pytest.raises(AccountDisabled):
        await service._confirm_concurrent_rehash(sessions, creds, "secret-pass")

    async def get_active(_s: AsyncSession, _uid: uuid.UUID) -> User:
        return me

    async def no_confirm(
        _s: AsyncSession,
        _c: LoginCredentials,
        _at: datetime,
        _h: str | None,
    ) -> User | None:
        return None

    monkeypatch.setattr(user_crud, "get", get_active)
    monkeypatch.setattr(user_crud, "record_verified_login", no_confirm)
    with pytest.raises(InvalidCredentials):
        await service._confirm_concurrent_rehash(sessions, creds, "secret-pass")


async def test_app_selfcheck_logs_pass_and_failure(
    caplog: pytest.LogCaptureFixture,
) -> None:
    def make_container(is_db_ok: bool, is_cache_ok: bool) -> Container:
        async def db_ping() -> bool:
            return is_db_ok

        async def cache_ping() -> bool:
            return is_cache_ok

        return cast(
            "Container",
            SimpleNamespace(
                settings=SimpleNamespace(postgres_target=lambda: "pg:5432/db"),
                database=SimpleNamespace(ping=db_ping),
                cache=SimpleNamespace(ping=cache_ping),
            ),
        )

    with caplog.at_level(logging.INFO, logger="auth.app"):
        await _selfcheck(make_container(True, True))
        await _selfcheck(make_container(True, False))

    events = [
        cast("dict[str, Any]", getattr(rec, "payload", {})).get("event")
        for rec in caplog.records
    ]
    assert "startup_selfcheck_passed" in events
    assert "startup_selfcheck_failed" in events

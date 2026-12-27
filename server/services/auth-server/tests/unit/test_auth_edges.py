"""验证认证服务的注册、刷新、嵌入会话、并发重散列及启动自检边界行为。"""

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
    VerifiedApiKey,
)
from auth_server.apps.auth.services.auth_service import AuthService
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.apps.auth.services.identity import Identity, SessionFactory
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

HASHER = PasswordHasher()  # 测试共用口令散列器
USER_ID = uuid.UUID("00000000-0000-4000-8000-000000000010")  # 主测试用户标识
OTHER_ID = uuid.UUID("00000000-0000-4000-8000-000000000011")  # 对照测试用户标识
GEN_ID = uuid.UUID("00000000-0000-4000-8000-000000000099")  # 测试刷新代际标识


class _StubTokens:
    """提供固定刷新授权结果的令牌服务桩。"""

    def __init__(self, grant: RefreshGrant) -> None:
        """初始化令牌服务桩。

        Args: grant。
        """
        self._grant = grant

    async def consume_refresh_grant(
        self, _token: str, *, now: datetime
    ) -> RefreshGrant:
        """返回预置的刷新授权对象。

        Args: _token, now。
        """
        del now
        return self._grant


class _StubApiKeys:
    """提供固定认证结果的 API 密钥服务桩。"""

    async def verify_detached(
        self, _sessions: SessionFactory, _key: str
    ) -> VerifiedApiKey:
        """返回固定的已校验 API 密钥结果。

        Args: _sessions, _key。
        """
        return VerifiedApiKey(
            key_id=USER_ID,
            user_id=USER_ID,
            should_touch=False,
            verified_at=utcnow(),
        )

    async def touch_verified(
        self, _session: AsyncSession, _verified: VerifiedApiKey
    ) -> None:
        """空实现密钥使用时间更新。

        Args: _session, _verified。
        """
        return None  # noqa: RET501


def _sessions(*, is_conflict: bool = False) -> SessionFactory:
    """构造返回假会话的会话工厂。

    Args: is_conflict。
    """

    @asynccontextmanager
    async def factory() -> AsyncIterator[AsyncSession]:
        """产出配置好的假数据库会话。"""
        yield cast("AsyncSession", _FakeSession(is_conflict=is_conflict))

    return factory


class _FakeSession:
    """模拟可按需抛出唯一约束冲突的最小数据库会话。"""

    def __init__(self, *, is_conflict: bool = False) -> None:
        """初始化假会话。

        Args: is_conflict。
        """
        self.added: list[object] = []
        self._is_conflict = is_conflict

    def add(self, item: object) -> None:
        """记录待新增对象。

        Args: item。
        """
        self.added.append(item)

    async def flush(self) -> None:
        """按配置模拟刷新成功或抛出唯一约束冲突。"""
        if self._is_conflict:
            raise IntegrityError("INSERT auth_users", None, Exception("dup"))


def _service(*, signup_enabled: bool = True) -> AuthService:
    """构造用于边界单测的认证服务实例。

    Args: signup_enabled。
    """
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
    """构造用于单元测试的内存用户对象。

    Args: is_active, user_id。
    """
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
    """验证刷新与嵌入会话接口拒绝不存在或已停用的用户。

    Args: monkeypatch。
    """
    service = _service()
    session = cast("AsyncSession", _FakeSession())

    async def missing_identity(
        _s: AsyncSession, _uid: uuid.UUID
    ) -> Identity | None:
        """模拟用户不存在。Args: _s, _uid。"""
        return None

    monkeypatch.setattr(auth_module, "load_identity_by_id", missing_identity)
    with pytest.raises(TokenInvalid):
        await service.refresh(session, refresh_token="tok")
    with pytest.raises(TokenInvalid):
        await service.create_embed_session(_sessions(), api_key="k")

    disabled = _user(is_active=False)

    async def disabled_identity(_s: AsyncSession, _uid: uuid.UUID) -> Identity:
        """返回已停用用户的身份对象。Args: _s, _uid。"""
        return Identity(disabled, frozenset(), frozenset(), frozenset())

    monkeypatch.setattr(auth_module, "load_identity_by_id", disabled_identity)
    with pytest.raises(AccountDisabled):
        await service.refresh(session, refresh_token="tok")


async def test_register_handles_missing_role_conflict_and_success(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证注册流程覆盖默认角色缺失、唯一冲突及正常成功分支。

    Args: monkeypatch。
    """
    service = _service(signup_enabled=True)
    payload = RegistrationIn(
        username="newuser",
        email="new@example.com",
        password="Password123!",
        full_name="New User",
    )

    async def no_role(_s: AsyncSession, _name: str) -> Role | None:
        """模拟默认角色不存在。Args: _s, _name。"""
        return None

    monkeypatch.setattr(role_crud, "get_by_name", no_role)
    with pytest.raises(InfraError):
        await service.register(_sessions(), payload=payload)

    role = Role(id=uuid.uuid4(), name="viewer", description="", is_builtin=True)

    async def found_role(_s: AsyncSession, _name: str) -> Role:
        """返回预置默认角色。Args: _s, _name。"""
        return role

    async def identity_of(_s: AsyncSession, user: User) -> Identity:
        """构造并返回注册用户身份对象。Args: _s, user。"""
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
    """验证自助注册按来源 IP 跨用户名执行限流。

    Args: monkeypatch。
    """
    service = _service(signup_enabled=True)
    role = Role(id=uuid.uuid4(), name="viewer", description="", is_builtin=True)

    async def found_role(_s: AsyncSession, _name: str) -> Role:
        """返回预置默认角色。Args: _s, _name。"""
        return role

    async def identity_of(_s: AsyncSession, user: User) -> Identity:
        """构造并返回注册用户身份对象。Args: _s, user。"""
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
    """验证更新个人资料邮箱冲突及并发重散列异常分支处理。

    Args: monkeypatch。
    """
    service = _service()
    me = _user()
    role = Role(id=uuid.uuid4(), name="viewer", description="", is_builtin=True)
    me.role = role
    me.role_id = role.id
    me.created_at = utcnow()
    me.updated_at = utcnow()
    identity = Identity(me, frozenset({"user:view"}), frozenset(), frozenset())

    with pytest.raises(Conflict):
        await service.update_me(
            cast("AsyncSession", _FakeSession(is_conflict=True)),
            identity=identity,
            payload=MeUpdateIn(email="other@example.com"),
        )

    updated = await service.update_me(
        cast("AsyncSession", _FakeSession()),
        identity=identity,
        payload=MeUpdateIn(full_name="Updated Bob"),
    )
    assert updated.full_name == "Updated Bob"
    assert updated.permissions == ["user:view"]

    @asynccontextmanager
    async def sessions() -> AsyncIterator[AsyncSession]:
        """产出假数据库会话。"""
        yield cast("AsyncSession", _FakeSession())

    creds = LoginCredentials.from_user(me)
    inactive = _user(is_active=False)

    async def get_inactive(_s: AsyncSession, _uid: uuid.UUID) -> User:
        """返回已停用用户对象。Args: _s, _uid。"""
        return inactive

    monkeypatch.setattr(user_crud, "get", get_inactive)
    with pytest.raises(AccountDisabled):
        await service._confirm_concurrent_rehash(sessions, creds, "secret-pass")

    async def get_active(_s: AsyncSession, _uid: uuid.UUID) -> User:
        """返回活跃用户对象。Args: _s, _uid。"""
        return me

    async def no_confirm(
        _s: AsyncSession,
        _c: LoginCredentials,
        _at: datetime,
        _h: str | None,
    ) -> User | None:
        """模拟并发重散列确认失败。Args: _s, _c, _at, _h。"""
        return None

    monkeypatch.setattr(user_crud, "get", get_active)
    monkeypatch.setattr(user_crud, "record_verified_login", no_confirm)
    with pytest.raises(InvalidCredentials):
        await service._confirm_concurrent_rehash(sessions, creds, "secret-pass")


async def test_app_selfcheck_logs_pass_and_failure(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证应用启动自检在依赖正常与异常时记录对应事件日志。

    Args: caplog。
    """

    def make_container(is_db_ok: bool, is_cache_ok: bool) -> Container:
        """构造用于自检测试的简化容器对象。Args: is_db_ok, is_cache_ok。"""

        async def db_ping() -> bool:
            """返回预设数据库探测结果。"""
            return is_db_ok

        async def cache_ping() -> bool:
            """返回预设缓存探测结果。"""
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

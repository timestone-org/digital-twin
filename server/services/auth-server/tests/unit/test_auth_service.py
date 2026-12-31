"""验证登录标识与稳定账号维度的失败计数、限流与成功清理契约。"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import datetime
from typing import cast

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.crud import user_crud
from auth_server.apps.auth.crud.user import LoginCredentials
from auth_server.apps.auth.errors import (
    InvalidCredentials,
    TooManyLoginAttempts,
)
from auth_server.apps.auth.models import User
from auth_server.apps.auth.schemas import MeUpdateIn, SessionOut
from auth_server.apps.auth.services import auth_service as auth_module
from auth_server.apps.auth.services.api_key_service import ApiKeyService
from auth_server.apps.auth.services.auth_service import AuthService
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.apps.auth.services.identity import Identity
from auth_server.apps.auth.services.token_service import TokenService
from lib.auth import PasswordHasher
from lib.cache import Cache
from lib.errors import Conflict
from lib.ratelimit import FixedWindowLimiter
from lib.testing import InMemoryCache
from lib.utils.timeutils import utcnow

PASSWORD = "correct-horse"  # 测试账号正确口令
LIMIT = 2  # 登录限流最大失败次数
HASHER = PasswordHasher()  # 测试共用口令散列器
USER = User(  # 测试共用账号实体
    id=uuid.UUID("00000000-0000-4000-8000-000000000001"),
    username="Alice",
    email="alice@example.com",
    hashed_password=HASHER.hash(PASSWORD),
    is_active=True,
)


@asynccontextmanager
async def session_factory() -> AsyncIterator[AsyncSession]:
    """产出用于单元测试的空异步会话占位。"""
    yield cast("AsyncSession", None)


class RacingSession:
    """模拟并发抢占唯一邮箱导致的数据库刷新冲突。"""

    async def flush(self) -> None:
        """抛出唯一约束冲突异常。"""
        raise IntegrityError("UPDATE auth_users", None, Exception("dup"))


def build_limiter(cache: InMemoryCache) -> FixedWindowLimiter:
    """构造登录限流器测试实例。

    Args: cache。
    """
    return FixedWindowLimiter(
        cache=cast("Cache", cache),
        namespace="login",
        limit=LIMIT,
        window_s=300,
    )


def build_service(limiter: FixedWindowLimiter) -> AuthService:
    """构造用于登录计数单测的认证服务实例。

    Args: limiter。
    """
    return AuthService(
        tokens=cast("TokenService", None),
        api_keys=cast("ApiKeyService", None),
        hasher=BoundedHasher(HASHER, max_concurrency=2, name="test"),
        login_limiter=limiter,
        account_login_limiter=replace(limiter, namespace="login-account"),
        signup_limiter=limiter,
        signup_enabled=False,
        signup_default_role="viewer",
        clock=utcnow,
    )


@pytest.fixture(autouse=True)
def known_account(monkeypatch: pytest.MonkeyPatch) -> None:
    """为本模块测试桩化已知账号的查询与会话签发依赖。

    Args: monkeypatch。
    """

    async def find_user(_session: AsyncSession, _login: str) -> User:
        """返回预置测试用户。Args: _session, _login。"""
        return USER

    async def identity_of(_session: AsyncSession, user: User) -> Identity:
        """构造并返回空权限用户身份。Args: _session, user。"""
        return Identity(user, frozenset(), frozenset(), frozenset())

    def session_out(_self: AuthService, _identity: Identity) -> SessionOut:
        """返回空会话响应占位。Args: _self, _identity。"""
        return cast("SessionOut", None)

    async def record_login(
        _session: AsyncSession,
        _credentials: LoginCredentials,
        _at: datetime,
        _upgraded_hash: str | None,
    ) -> User:
        """返回预置测试用户。

        Args: _session, _credentials, _at, _upgraded_hash。
        """
        return USER

    monkeypatch.setattr(user_crud, "get_by_login", find_user)
    monkeypatch.setattr(user_crud, "record_verified_login", record_login)
    monkeypatch.setattr(auth_module, "load_identity", identity_of)
    monkeypatch.setattr(AuthService, "_session_out", session_out)


async def login(service: AuthService, identifier: str) -> None:
    """使用正确口令调用登录服务。

    Args: service, identifier。
    """
    await service.login(
        session_factory,
        login=identifier,
        password=PASSWORD,
    )


@pytest.mark.parametrize(
    "identifier",
    ["alice", " ALICE ", "alice@example.com", "  Alice@Example.COM "],
)
async def test_successful_logins_never_exhaust_the_limit(
    identifier: str,
) -> None:
    """验证持续登录成功不会消耗失败限流额度。

    Args: identifier。
    """
    limiter = build_limiter(InMemoryCache())
    service = build_service(limiter)
    for _ in range(LIMIT + 1):
        await login(service, identifier)
    assert await limiter.hit(identifier.strip().lower()) == 1


@pytest.mark.parametrize("identifier", [USER.username, USER.email])
async def test_known_login_identifier_counts_against_the_account(
    identifier: str,
) -> None:
    """验证已知账号登录失败同时计入标识与账号维度计数。

    Args: identifier。
    """
    cache = InMemoryCache()
    service = build_service(build_limiter(cache))

    with pytest.raises(InvalidCredentials):
        await service.login(session_factory, login=identifier, password="wrong")

    assert await cache.get(f"ratelimit:login-account:{USER.id}") == "1"
    assert await cache.get(f"ratelimit:login:{identifier.lower()}") == "1"


async def test_success_clears_account_attempts() -> None:
    """验证登录成功会清理账号维度的失败计数。"""
    cache = InMemoryCache()
    key = f"ratelimit:login-account:{USER.id}"
    await cache.incr_in_window(key, window_s=300)

    await login(build_service(build_limiter(cache)), USER.email)

    assert await cache.get(key) is None


async def test_unknown_login_keeps_alias_guard_and_dummy_verification(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未知登录标识仅累计标识维度计数并执行占位散列校验。

    Args: monkeypatch。
    """
    seen: list[bool] = []

    async def find_nobody(_session: AsyncSession, _login: str) -> None:
        """模拟账号不存在。Args: _session, _login。"""
        return None  # noqa: RET501

    async def verify_dummy(
        _hasher: BoundedHasher, _password: str, encoded: str
    ) -> bool:
        """记录占位散列格式并返回校验失败。

        Args: _hasher, _password, encoded。
        """
        seen.append(encoded.startswith("$argon2id$"))
        return False

    monkeypatch.setattr(user_crud, "get_by_login", find_nobody)
    monkeypatch.setattr(BoundedHasher, "verify", verify_dummy)
    cache = InMemoryCache()
    service = build_service(build_limiter(cache))

    with pytest.raises(InvalidCredentials):
        await service.login(
            session_factory, login="absent-fixture", password="wrong"
        )

    assert seen == [True]
    assert cache.store == {"ratelimit:login:absent-fixture": "1"}


async def test_email_login_also_clears_the_username_count() -> None:
    """验证使用邮箱登录成功后一并清空用户名失败计数。"""
    limiter = build_limiter(InMemoryCache())
    for _ in range(LIMIT):
        await limiter.hit("alice")
    await login(build_service(limiter), "alice@example.com")
    assert await limiter.hit("alice") == 1


async def test_username_login_also_clears_the_email_count() -> None:
    """验证使用用户名登录成功后一并清空邮箱失败计数。"""
    limiter = build_limiter(InMemoryCache())
    for _ in range(LIMIT):
        await limiter.hit("alice@example.com")
    await login(build_service(limiter), "alice")
    assert await limiter.hit("alice@example.com") == 1


async def test_failed_logins_still_hit_the_limit() -> None:
    """验证连续登录失败触发限流并抛出专用错误码。"""
    service = build_service(build_limiter(InMemoryCache()))
    for _ in range(LIMIT):
        with pytest.raises(InvalidCredentials):
            await service.login(
                session_factory, login="alice@example.com", password="wrong"
            )
    with pytest.raises(TooManyLoginAttempts) as caught:
        await login(service, "alice@example.com")
    assert caught.value.code == 40111


async def test_email_taken_by_a_concurrent_update_is_a_conflict() -> None:
    """验证更新邮箱发生并发唯一约束冲突时抛出冲突错误。"""
    me = User(
        id=USER.id,
        username="alice",
        email="alice@example.com",
        hashed_password=USER.hashed_password,
        is_active=True,
    )
    service = build_service(build_limiter(InMemoryCache()))
    identity = Identity(me, frozenset(), frozenset(), frozenset())
    with pytest.raises(Conflict):
        await service.update_me(
            cast("AsyncSession", RacingSession()),
            identity=identity,
            payload=MeUpdateIn(email="bob@example.com"),
        )

"""验证异步口令散列器的线程隔离、并发上限与队列关闭契约。"""

import asyncio
import threading
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.crud import user_crud
from auth_server.apps.auth.errors import InvalidCredentials, TokenInvalid
from auth_server.apps.auth.models import ApiKey, User
from auth_server.apps.auth.services.api_key_service import ApiKeyService
from auth_server.apps.auth.services.auth_service import AuthService
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.apps.auth.services.token_service import TokenService
from auth_server.container import build_container
from auth_server.settings import Settings
from lib.auth import PasswordHasher
from lib.cache import Cache, CacheLike
from lib.ratelimit import FixedWindowLimiter
from lib.testing import FrozenClock, InMemoryCache
from lib.utils.timeutils import utcnow

PASSWORD = "correct-horse"  # 测试用明文口令
MAX_CONCURRENCY = 2  # 测试并发上限
CALLERS = 8  # 并发调用方数量
THREAD_WAIT_S = 5.0  # 线程同步等待超时

HASHER = PasswordHasher()  # 共享口令散列器
STORED = HASHER.hash(PASSWORD)  # 预计算的测试散列值


class SpyHasher(PasswordHasher):
    """记录执行线程与并发峰值的测试散列器。"""

    def __init__(self) -> None:
        """初始化记录器状态。"""
        super().__init__()
        self._lock = threading.Lock()
        self._active = 0
        self.peak = 0
        self.threads: set[int] = set()

    def _enter(self) -> None:
        """记录进入散列执行时的线程与活跃并发数。"""
        with self._lock:
            self._active += 1
            self.peak = max(self.peak, self._active)
            self.threads.add(threading.get_ident())

    def _leave(self) -> None:
        """递减当前活跃并发计数。"""
        with self._lock:
            self._active -= 1

    def hash(self, raw: str) -> str:
        """计算口令散列并采集并发统计。

        Args: raw。
        """
        self._enter()
        try:
            return super().hash(raw)
        finally:
            self._leave()

    def verify(self, raw: str, hashed: str) -> bool:
        """校验口令散列并采集并发统计。

        Args: raw, hashed。
        """
        self._enter()
        try:
            return super().verify(raw, hashed)
        finally:
            self._leave()


class HeldHasher(PasswordHasher):
    """可阻塞校验进度的测试散列器。"""

    def __init__(self) -> None:
        """初始化同步事件。"""
        super().__init__()
        self.started = threading.Event()
        self.released = threading.Event()

    def verify(self, raw: str, hashed: str) -> bool:
        """在收到放行信号前暂停校验执行。

        Args: raw, hashed。
        """
        self.started.set()
        self.released.wait(THREAD_WAIT_S)
        return super().verify(raw, hashed)


def bounded(spy: PasswordHasher, limit: int = MAX_CONCURRENCY) -> BoundedHasher:
    """构造测试用有界异步散列器。

    Args: spy, limit。
    """
    return BoundedHasher(spy, max_concurrency=limit, name="test")


def assert_off_loop_and_bounded(spy: SpyHasher) -> None:
    """断言散列未在调用线程执行且未超过并发上限。

    Args: spy。
    """
    assert spy.threads
    assert threading.get_ident() not in spy.threads
    assert spy.peak <= MAX_CONCURRENCY


def build_auth(spy: SpyHasher) -> AuthService:
    """构造绑定测试散列器的认证服务。

    Args: spy。
    """
    limiter = FixedWindowLimiter(
        cache=cast("Cache", InMemoryCache()),
        namespace="login",
        limit=CALLERS * 2,
        window_s=300,
    )
    return AuthService(
        tokens=cast("TokenService", None),
        api_keys=cast("ApiKeyService", None),
        hasher=bounded(spy),
        login_limiter=limiter,
        account_login_limiter=replace(limiter, namespace="login-account"),
        signup_limiter=limiter,
        signup_enabled=False,
        signup_default_role="viewer",
        clock=utcnow,
    )


def build_api_keys(spy: SpyHasher) -> ApiKeyService:
    """构造绑定测试散列器的 API 密钥服务。

    Args: spy。
    """
    return ApiKeyService(
        hasher=bounded(spy),
        cache=cast("CacheLike", InMemoryCache()),
        clock=FrozenClock(utcnow()),
        verify_cache_ttl_s=60,
        touch_interval_s=60,
    )


async def test_round_trip_keeps_the_sync_hasher_semantics() -> None:
    """验证异步散列器与同步散列器语义一致。"""
    hasher = bounded(HASHER)
    stored = await hasher.hash(PASSWORD)
    assert await hasher.verify(PASSWORD, stored)
    assert not await hasher.verify("wrong", stored)
    assert not hasher.needs_rehash(stored)


async def test_hashing_runs_off_the_loop_within_the_limit() -> None:
    """验证并发散列在独立线程且受并发上限约束。"""
    spy = SpyHasher()
    hasher = bounded(spy)
    await asyncio.gather(*(hasher.hash(PASSWORD) for _ in range(CALLERS)))
    assert_off_loop_and_bounded(spy)


@pytest.mark.parametrize(
    "account",
    [
        pytest.param(User(hashed_password=STORED), id="known-account"),
        pytest.param(None, id="timing-decoy"),
    ],
)
async def test_concurrent_logins_share_the_bounded_lane(
    monkeypatch: pytest.MonkeyPatch, account: User | None
) -> None:
    """验证并发登录共享有界散列通道。

    Args: monkeypatch, account。
    """

    async def find_user(_session: AsyncSession, _login: str) -> User | None:
        """返回预置测试账号。

        Args: _session, _login。
        """
        return account

    @asynccontextmanager
    async def sessions() -> AsyncIterator[AsyncSession]:
        """提供空异步会话上下文。"""
        yield cast("AsyncSession", None)

    monkeypatch.setattr(user_crud, "get_by_login", find_user)
    spy = SpyHasher()
    service = build_auth(spy)
    outcomes = await asyncio.gather(
        *(
            service.login(
                sessions,
                login=f"user-{index}",
                password="wrong",
            )
            for index in range(CALLERS)
        ),
        return_exceptions=True,
    )
    assert all(isinstance(item, InvalidCredentials) for item in outcomes)
    assert_off_loop_and_bounded(spy)


async def test_api_key_checks_share_the_bounded_lane() -> None:
    """验证并发 API 密钥校验共享有界散列通道。"""
    spy = SpyHasher()
    service = build_api_keys(spy)
    rows = [
        ApiKey(id=uuid.uuid4(), hashed_secret=STORED) for _ in range(CALLERS)
    ]
    outcomes = await asyncio.gather(
        *(
            service._assert_secret_hash(
                row.id,
                row.hashed_secret,
                secret="forged",
                raw="dtk_x_forged",
            )
            for row in rows
        ),
        return_exceptions=True,
    )
    assert all(isinstance(item, TokenInvalid) for item in outcomes)
    assert_off_loop_and_bounded(spy)


async def test_close_cancels_the_queue_but_not_the_running_hash() -> None:
    """验证关闭散列器只取消排队任务而不中断执行中任务。"""
    held = HeldHasher()
    hasher = bounded(held, limit=1)
    running = asyncio.ensure_future(hasher.verify(PASSWORD, STORED))
    assert await asyncio.to_thread(held.started.wait, THREAD_WAIT_S)
    queued = asyncio.ensure_future(hasher.verify(PASSWORD, STORED))
    await asyncio.sleep(0)
    await hasher.close()
    with pytest.raises(asyncio.CancelledError):
        await queued
    held.released.set()
    assert await running


def test_default_lanes_stay_within_the_memory_budget() -> None:
    """验证默认并发通道总和处于内存预算范围内。"""
    fields = Settings.model_fields
    password = fields["argon2_password_max_concurrency"].default
    api_key = fields["argon2_api_key_max_concurrency"].default
    assert password + api_key <= 4


def test_api_keys_get_their_own_lane() -> None:
    """验证 API 密钥服务使用独立于口令的散列通道。"""
    settings = Settings(
        jwt_secret="j" * 32,
        edge_signing_secret="s" * 32,
        edge_service_key="k" * 32,
        postgres_host="db",
        postgres_user="auth",
        postgres_password="unused",
        postgres_db="digitaltwin",
        redis_host="redis",
    )
    container = build_container(settings)
    assert container.auth.hasher is container.hasher
    assert container.api_keys.hasher is not container.hasher

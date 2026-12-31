"""验证登录与修改口令时的并发隔离、连接释放与刷新代次契约。"""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.pool import AsyncAdaptedQueuePool

from auth_server.app import build_app
from auth_server.apps.auth.crud import role_crud
from auth_server.apps.auth.errors import (
    CurrentPasswordIncorrect,
    InvalidCredentials,
)
from auth_server.apps.auth.models import User
from auth_server.apps.auth.schemas import ChangePasswordIn
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.container import Container
from auth_server.settings import API_PREFIX
from lib.ratelimit import FixedWindowLimiter
from lib.testing import deferred_commit_failure

pytestmark = [
    pytest.mark.requires_postgres,
    pytest.mark.usefixtures("_database_required"),
]
INITIAL = "InitialTestPass902"  # 初始测试口令
CHANGED = "ChangedTestPass902"  # 首次变更口令
LATE = "LaterTestPass902"  # 并发滞后口令


@pytest.fixture
async def account(container: Container) -> AsyncIterator[UUID]:
    """创建并在用例结束后清理临时测试账号。

    Args: container。
    """
    name = f"generation-{uuid4().hex[:12]}"
    encoded = await container.hasher.hash(INITIAL)
    async with container.database.session() as session:
        role = await role_crud.get_by_name(session, "viewer")
        assert role is not None
        row = User(
            username=name,
            email=name + "@example.test",
            hashed_password=encoded,
            role_id=role.id,
        )
        session.add(row)
        await session.flush()
        account_id = row.id
    try:
        yield account_id
    finally:
        async with container.database.session() as session:
            await session.execute(delete(User).where(User.id == account_id))


async def test_already_verified_password_cannot_replace_a_concurrent_reset(
    container: Container, account: UUID
) -> None:
    """验证并发重置口令后旧会话不能再用旧口令完成修改。

    Args: container, account。
    """
    async with container.database.session() as session:
        user = await session.get(User, account)
        assert user is not None
        stale_hash = user.hashed_password
    await container.auth.change_password_with_sessions(
        container.database.session,
        user_id=account,
        current_hashed_password=stale_hash,
        payload=ChangePasswordIn(
            current_password=INITIAL, new_password=CHANGED
        ),
    )
    with pytest.raises(CurrentPasswordIncorrect):
        await container.auth.change_password_with_sessions(
            container.database.session,
            user_id=account,
            current_hashed_password=stale_hash,
            payload=ChangePasswordIn(
                current_password=INITIAL, new_password=LATE
            ),
        )


async def test_rehash_preserves_the_refresh_generation(
    container: Container, account: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证登录触发口令重散列后原有刷新代次保持有效。

    Args: container, account, monkeypatch。
    """
    async with container.database.session() as session:
        user = await session.get(User, account)
        assert user is not None
        initial_hash = user.hashed_password
        name = user.username
    await container.auth.change_password_with_sessions(
        container.database.session,
        user_id=account,
        current_hashed_password=initial_hash,
        payload=ChangePasswordIn(
            current_password=INITIAL, new_password=CHANGED
        ),
    )
    async with container.database.session() as session:
        user = await session.get(User, account)
        assert user is not None
        generation = user.refresh_generation
        assert generation is not None
        issued = container.tokens.issue_pair(user.id, generation=generation)
    monkeypatch.setattr(BoundedHasher, "needs_rehash", lambda *_: True)
    await container.auth.login(
        container.database.session, login=name, password=CHANGED
    )
    async with container.database.session() as session:
        refreshed = await container.auth.refresh(
            session, refresh_token=issued.refresh_token
        )
        assert refreshed.user.id == account


async def _concurrent_update(
    container: Container, account: UUID, name: str, update: str
) -> None:
    """提交与登录凭据核对交错的操作。

    Args: container, account, name, update。
    """
    if update == "concurrent_rehash":
        await container.auth.login(
            container.database.session, login=name, password=INITIAL
        )
        return
    if update == "legacy_reset":
        async with container.database.session() as session:
            current = await session.get(User, account)
            assert current is not None
            current.hashed_password = await container.hasher.hash(CHANGED)
        return
    async with container.database.session() as session:
        current = await session.get(User, account)
        assert current is not None
        current_hash = current.hashed_password
    await container.auth.change_password_with_sessions(
        container.database.session,
        user_id=account,
        current_hashed_password=current_hash,
        payload=ChangePasswordIn(
            current_password=INITIAL, new_password=CHANGED
        ),
    )


@pytest.mark.parametrize(
    "update",
    ["reset", "reset_during_rehash", "concurrent_rehash", "legacy_reset"],
)
async def test_login_rechecks_concurrent_credential_updates(
    container: Container,
    account: UUID,
    monkeypatch: pytest.MonkeyPatch,
    update: str,
) -> None:
    """验证登录在并发凭据变更后能正确放行或拒绝。

    Args: container, account, monkeypatch, update。
    """
    checked, resume = asyncio.Event(), asyncio.Event()
    verify = BoundedHasher.verify

    async def delayed(
        hasher: BoundedHasher, password: str, encoded: str
    ) -> bool:
        """在校验成功后暂停以模拟并发操作交错。

        Args: hasher, password, encoded。
        """
        valid = await verify(hasher, password, encoded)
        if valid and password == INITIAL and not checked.is_set():
            checked.set()
            await asyncio.wait_for(resume.wait(), timeout=10)
        return valid

    monkeypatch.setattr(BoundedHasher, "verify", delayed)
    monkeypatch.setattr(
        BoundedHasher,
        "needs_rehash",
        lambda *_: update in {"reset_during_rehash", "concurrent_rehash"},
    )
    async with container.database.session() as session:
        user = await session.get(User, account)
        assert user is not None
        name = user.username

    async def login() -> None:
        """执行待测账号登录流程。"""
        await container.auth.login(
            container.database.session, login=name, password=INITIAL
        )

    task = asyncio.create_task(login())
    try:
        await asyncio.wait_for(checked.wait(), timeout=10)
        await _concurrent_update(container, account, name, update)
    finally:
        resume.set()
    if update == "concurrent_rehash":
        await task
    else:
        with pytest.raises(InvalidCredentials):
            await task


async def test_login_releases_the_connection_for_hashes_and_cache(
    container: Container,
    account: UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证登录在执行散列与限流重置时不占用数据库连接。

    Args: container, account, monkeypatch。
    """
    async with container.database.session() as session:
        user = await session.get(User, account)
        assert user is not None
        login = user.username
    pool = container.database.engine.sync_engine.pool
    assert isinstance(pool, AsyncAdaptedQueuePool)
    observed: list[tuple[str, int]] = []
    original_verify, original_hash = BoundedHasher.verify, BoundedHasher.hash
    original_reset = FixedWindowLimiter.reset

    async def verify(
        hasher: BoundedHasher, password: str, encoded: str
    ) -> bool:
        """记录口令校验时的连接池借出数量。

        Args: hasher, password, encoded。
        """
        observed.append(("verify", pool.checkedout()))
        return await original_verify(hasher, password, encoded)

    async def rehash(hasher: BoundedHasher, password: str) -> str:
        """记录口令重散列时的连接池借出数量。

        Args: hasher, password。
        """
        observed.append(("hash", pool.checkedout()))
        return await original_hash(hasher, password)

    async def reset(limiter: FixedWindowLimiter, key: str) -> None:
        """记录限流重置时的连接池借出数量。

        Args: limiter, key。
        """
        observed.append(("reset", pool.checkedout()))
        await original_reset(limiter, key)

    monkeypatch.setattr(BoundedHasher, "verify", verify)
    monkeypatch.setattr(BoundedHasher, "hash", rehash)
    monkeypatch.setattr(BoundedHasher, "needs_rehash", lambda *_: True)
    monkeypatch.setattr(FixedWindowLimiter, "reset", reset)
    application = build_app(container.settings)
    application.state.container = container
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=application),
        base_url="http://auth-test",
    ) as client:
        response = await client.post(
            f"{API_PREFIX}/sessions",
            json={"username": login, "password": INITIAL},
        )
    assert response.status_code == 201
    assert response.json()["data"]["user"]["id"] == str(account)
    assert {kind for kind, _ in observed} == {"verify", "hash", "reset"}
    assert all(count == 0 for _, count in observed), observed


async def test_account_attempt_uses_the_released_database_pool(
    container: Container, account: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证登录限流计数在数据库连接释放后执行。

    Args: container, account, monkeypatch。
    """
    async with container.database.session() as session:
        user = await session.get(User, account)
        assert user is not None
        login = user.email
    pool = container.database.engine.sync_engine.pool
    assert isinstance(pool, AsyncAdaptedQueuePool)
    observed: list[tuple[str, str, int]] = []
    hit_attempt = FixedWindowLimiter.hit

    async def hit(limiter: FixedWindowLimiter, key: str) -> int:
        """记录限流计数时的连接池借出数量。

        Args: limiter, key。
        """
        observed.append((limiter.namespace, key, pool.checkedout()))
        return await hit_attempt(limiter, key)

    monkeypatch.setattr(FixedWindowLimiter, "hit", hit)
    saved = await container.auth.login(
        container.database.session, login=login, password=INITIAL
    )

    assert saved.user.id == account
    assert observed == [
        ("login", login.lower(), 0),
        ("login-account", str(account), 0),
    ]


async def test_login_requires_a_committed_success_record(
    container: Container,
    account: UUID,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证登录成功记录提交失败时返回错误且不清除限流计数。

    Args: container, account, monkeypatch。
    """
    open_session = container.database.session
    async with open_session() as session:
        user = await session.get(User, account)
        assert user is not None
        payload = {"username": user.username, "password": INITIAL}

    reset_keys: list[str] = []

    async def reset(_limiter: FixedWindowLimiter, key: str) -> None:
        """记录被触发重置的限流键。

        Args: _limiter, key。
        """
        reset_keys.append(key)

    reads_remaining = 1

    @asynccontextmanager
    async def fail_record_commit() -> AsyncIterator[AsyncSession]:
        """使后续写事务在提交阶段失败以验证回滚契约。"""
        nonlocal reads_remaining
        factory = (
            open_session
            if reads_remaining
            else deferred_commit_failure(open_session)
        )
        reads_remaining -= 1
        async with factory() as session:
            yield session

    application = build_app(container.settings)
    application.state.container = container
    transport = httpx.ASGITransport(app=application, raise_app_exceptions=False)
    monkeypatch.setattr(FixedWindowLimiter, "reset", reset)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://auth-test"
    ) as client:
        with monkeypatch.context() as patch:
            patch.setattr(container.database, "session", fail_record_commit)
            rejected = await client.post(f"{API_PREFIX}/sessions", json=payload)
        assert rejected.status_code == 500
        assert rejected.json()["trace_id"]
        assert not reset_keys
        async with open_session() as session:
            user = await session.get(User, account)
            assert user is not None
            assert user.last_login_at is None

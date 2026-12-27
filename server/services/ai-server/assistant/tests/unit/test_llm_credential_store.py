"""验证供应商登录凭据存储的续期并发控制、退避策略、唯一性约束与脱敏契约。"""

import asyncio
import datetime as dt
import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from sqlalchemy.exc import IntegrityError

from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.enums import AUTH_MODE_CHATGPT
from ai_server.apps.llm_providers.errors import (
    LlmCredentialNotFound,
    LlmCredentialStale,
    LlmLoginRejected,
    LlmLoginUpstreamUnavailable,
    LlmProviderNotFound,
)
from ai_server.apps.llm_providers.models import LlmProviderCredential
from ai_server.apps.llm_providers.services.credential_store import (
    REFRESH_REJECTED_BACKOFF_S,
    CredentialStore,
    masked,
)
from ai_server.apps.llm_providers.services.tokens import TokenBundle
from lib.crypto import SecretCipher
from lib.testing import InMemoryCache

PROVIDER = uuid.UUID("0192f0aa-0000-7000-8000-000000000003")  # 测试供应商主键
LOCK_KEY = f"llm-credential-refresh:{PROVIDER}"  # 凭据刷新锁键名
BACKOFF_KEY = f"llm-credential-refresh-rejected:{PROVIDER}"  # 刷新拒绝退避键名
ROW_VERSION_AFTER_ONE_FAILURE = 2  # 单次刷新失败后的预期行版本
CIPHER = SecretCipher("k" * 32, label="test")  # 测试加密器


def bundle(refresh_token: str, *, is_stale: bool) -> TokenBundle:
    """构造有效或过期的测试令牌包。Args: refresh_token, is_stale。"""
    lifetime = dt.timedelta(hours=-1 if is_stale else 1)
    return TokenBundle(
        access_token=f"access-of-{refresh_token}",
        refresh_token=refresh_token,
        expires_at=dt.datetime.now(dt.UTC) + lifetime,
    )


@dataclass
class FakeOAuth:
    """模拟令牌续期接口并记录调用过的刷新令牌。"""

    error: Exception | None = None
    used: list[str] = field(default_factory=list[str])

    async def refresh(
        self,
        refresh_token: str,
        *,
        fallback_bundle: TokenBundle | None = None,
    ) -> TokenBundle:
        """记录刷新令牌并返回新令牌包或抛出预设错误。

        Args: refresh_token, fallback_bundle。
        """
        del fallback_bundle
        self.used.append(refresh_token)
        if self.error is not None:
            raise self.error
        return bundle(f"{refresh_token}-next", is_stale=False)


@dataclass
class RacingCache(InMemoryCache):
    """模拟抢锁前凭据已被其他持锁方更新的缓存。"""

    row: Any = None
    rotated: TokenBundle | None = None

    async def set_if_absent(self, key: str, value: str, *, ttl_s: int) -> bool:
        """必要时模拟并发轮换后尝试写入键值。Args: key, value, ttl_s。"""
        if self.rotated is not None:
            self.row.token_enc = self.rotated.to_cipher_text(CIPHER)
        return await super().set_if_absent(key, value, ttl_s=ttl_s)


@asynccontextmanager
async def _session() -> AsyncGenerator[Any]:
    """提供占位异步会话上下文。"""
    yield object()


def build_store(
    monkeypatch: pytest.MonkeyPatch,
    *,
    oauth: FakeOAuth,
    rotated: TokenBundle | None = None,
) -> tuple[CredentialStore, RacingCache]:
    """构造预置过期凭据的测试凭据存储。Args: monkeypatch, oauth, rotated。"""
    row = LlmProviderCredential(
        provider_id=PROVIDER,
        token_enc=bundle("old", is_stale=True).to_cipher_text(CIPHER),
        row_version=1,
    )

    async def found(_session: object, _provider_id: uuid.UUID) -> Any:
        """返回预设的凭据记录。Args: _session, _provider_id。"""
        return row

    monkeypatch.setattr(crud.credential, "by_provider", found)
    monkeypatch.setattr(crud.credential, "by_provider_for_update", found)
    cache = RacingCache(row=row, rotated=rotated)
    store = CredentialStore(
        sessions=_session,
        cipher=CIPHER,
        oauth=cast(Any, oauth),
        cache=cast(Any, cache),
    )
    return store, cache


async def test_a_refresh_someone_else_finished_is_not_repeated(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证他人已完成续期时不重复发起刷新并释放锁。Args: monkeypatch。"""
    oauth = FakeOAuth()
    store, cache = build_store(
        monkeypatch, oauth=oauth, rotated=bundle("rotated", is_stale=False)
    )

    leased = await store.lease(PROVIDER)

    assert oauth.used == []
    assert leased.access_token == "access-of-rotated"
    assert LOCK_KEY not in cache.store


async def test_a_refresh_uses_the_token_read_under_the_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证续期使用加锁后读取的最新刷新令牌。Args: monkeypatch。"""
    oauth = FakeOAuth()
    store, _ = build_store(
        monkeypatch, oauth=oauth, rotated=bundle("rotated", is_stale=True)
    )

    await store.lease(PROVIDER)

    assert oauth.used == ["rotated"]


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (LlmLoginUpstreamUnavailable("连不上"), LlmLoginUpstreamUnavailable),
        (LlmLoginRejected("作废了"), LlmCredentialStale),
    ],
)
async def test_a_failed_refresh_lets_go_of_the_lock(
    monkeypatch: pytest.MonkeyPatch,
    error: Exception,
    expected: type[Exception],
) -> None:
    """验证续期失败时会释放刷新锁。Args: monkeypatch, error, expected。"""
    store, cache = build_store(monkeypatch, oauth=FakeOAuth(error=error))

    with pytest.raises(expected):
        await store.lease(PROVIDER)

    assert LOCK_KEY not in cache.store


async def test_a_rejected_refresh_is_not_retried_inside_the_backoff(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证续期被拒后在退避窗口内不重复请求上游。Args: monkeypatch。"""
    oauth = FakeOAuth(error=LlmLoginRejected("作废了"))
    store, cache = build_store(monkeypatch, oauth=oauth)

    for _ in range(3):
        with pytest.raises(LlmCredentialStale):
            await store.lease(PROVIDER)

    assert oauth.used == ["old"]
    assert cache.row.row_version == ROW_VERSION_AFTER_ONE_FAILURE
    assert cache.ttl_s[BACKOFF_KEY] == REFRESH_REJECTED_BACKOFF_S
    assert LOCK_KEY not in cache.store


async def test_a_rejected_refresh_is_retried_once_the_backoff_ends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证退避窗口结束后允许重新尝试续期。Args: monkeypatch。"""
    oauth = FakeOAuth(error=LlmLoginRejected("上游 503"))
    store, cache = build_store(monkeypatch, oauth=oauth)
    with pytest.raises(LlmCredentialStale):
        await store.lease(PROVIDER)

    await cache.delete(BACKOFF_KEY)
    oauth.error = None
    leased = await store.lease(PROVIDER)

    assert oauth.used == ["old", "old"]
    assert leased.access_token == "access-of-old-next"


async def test_a_login_made_inside_the_backoff_is_leased_at_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证退避期内重新保存凭据后可立即租用。Args: monkeypatch。"""
    oauth = FakeOAuth(error=LlmLoginRejected("作废了"))
    store, _ = build_store(monkeypatch, oauth=oauth)
    with pytest.raises(LlmCredentialStale):
        await store.lease(PROVIDER)

    await store.save(
        PROVIDER,
        bundle("relogged", is_stale=False),
        auth_mode=AUTH_MODE_CHATGPT,
        actor="tester",
    )
    leased = await store.lease(PROVIDER)

    assert oauth.used == ["old"]
    assert leased.access_token == "access-of-relogged"


async def test_an_unreachable_upstream_starts_no_backoff(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证上游不可达错误不会写入拒绝退避键。Args: monkeypatch。"""
    oauth = FakeOAuth(error=LlmLoginUpstreamUnavailable("连不上"))
    store, cache = build_store(monkeypatch, oauth=oauth)

    with pytest.raises(LlmLoginUpstreamUnavailable):
        await store.lease(PROVIDER)

    assert BACKOFF_KEY not in cache.store


def test_a_credential_row_belongs_to_one_provider_only() -> None:
    """验证凭据表对供应商外键施加唯一约束。"""
    unique = {
        column.name
        for constraint in LlmProviderCredential.__table__.constraints
        for column in getattr(constraint, "columns", [])
        if constraint.__class__.__name__ == "UniqueConstraint"
    }
    assert "provider_id" in unique


def test_the_login_dies_with_the_provider_row() -> None:
    """验证凭据表外键配置为随供应商级联删除。"""
    rules = {
        key.ondelete
        for key in LlmProviderCredential.__table__.foreign_key_constraints
    }
    assert rules == {"CASCADE"}


def test_an_account_label_keeps_only_its_tail() -> None:
    """验证账号标识脱敏仅保留尾部且兼容短串与空值。"""
    assert masked("acct_1234567890") == "…567890"
    assert masked("abc") == "abc"
    assert masked(None) is None
    assert masked("") is None


async def test_forget_during_inflight_refresh_never_resurrects_credential(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证续期在途期间删除凭据后不会复活旧记录。Args: monkeypatch。"""
    holder: dict[str, LlmProviderCredential | None] = {
        "row": LlmProviderCredential(
            id=uuid.uuid4(),
            provider_id=PROVIDER,
            auth_mode=AUTH_MODE_CHATGPT,
            token_enc=bundle("old", is_stale=True).to_cipher_text(CIPHER),
            row_version=1,
        )
    }

    async def _find(_session: object, _provider_id: uuid.UUID) -> Any:
        """返回当前模拟持有的凭据行。Args: _session, _provider_id。"""
        return holder["row"]

    class _FakeSession:
        """模拟执行删除操作时清空持有行的会话。"""

        async def delete(self, _row: object) -> None:
            """清空当前持有的模拟凭据行。Args: _row。"""
            holder["row"] = None

    @asynccontextmanager
    async def _sessions() -> AsyncGenerator[Any]:
        """产出模拟删除会话上下文。"""
        yield _FakeSession()

    started = asyncio.Event()
    release = asyncio.Event()

    class _BlockingOAuth:
        """阻塞等待放行后再返回新令牌包的模拟接口。"""

        async def refresh(
            self,
            _refresh_token: str,
            *,
            fallback_bundle: TokenBundle | None = None,
        ) -> TokenBundle:
            """阻塞至事件触发后返回测试令牌包。

            Args: _refresh_token, fallback_bundle。
            """
            del fallback_bundle
            started.set()
            await release.wait()
            return bundle("resurrected", is_stale=False)

    monkeypatch.setattr(crud.credential, "by_provider", _find)
    monkeypatch.setattr(crud.credential, "by_provider_for_update", _find)
    store = CredentialStore(
        sessions=_sessions,
        cipher=CIPHER,
        oauth=cast("Any", _BlockingOAuth()),
        cache=cast("Any", InMemoryCache()),
    )

    task = asyncio.create_task(store.lease(PROVIDER))
    await started.wait()
    assert await store.forget(PROVIDER) is True
    assert holder["row"] is None
    release.set()

    with pytest.raises(LlmCredentialNotFound):
        await task
    assert holder["row"] is None


async def test_relogin_during_inflight_refresh_preserves_new_credential(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证续期在途期间重登新账号不会覆盖新凭据。Args: monkeypatch。"""
    holder: dict[str, LlmProviderCredential | None] = {
        "row": LlmProviderCredential(
            id=uuid.uuid4(),
            provider_id=PROVIDER,
            auth_mode=AUTH_MODE_CHATGPT,
            token_enc=bundle("old-acct", is_stale=True).to_cipher_text(CIPHER),
            row_version=1,
        )
    }

    async def _find(_session: object, _provider_id: uuid.UUID) -> Any:
        """返回当前模拟持有的凭据行。Args: _session, _provider_id。"""
        return holder["row"]

    started = asyncio.Event()
    release = asyncio.Event()

    class _BlockingOAuth:
        """阻塞等待放行后再返回旧账号续期结果的模拟接口。"""

        async def refresh(
            self,
            _refresh_token: str,
            *,
            fallback_bundle: TokenBundle | None = None,
        ) -> TokenBundle:
            """阻塞至事件触发后返回测试令牌包。

            Args: _refresh_token, fallback_bundle。
            """
            del fallback_bundle
            started.set()
            await release.wait()
            return bundle("old-acct-refreshed", is_stale=False)

    monkeypatch.setattr(crud.credential, "by_provider", _find)
    monkeypatch.setattr(crud.credential, "by_provider_for_update", _find)
    store = CredentialStore(
        sessions=_session,
        cipher=CIPHER,
        oauth=cast("Any", _BlockingOAuth()),
        cache=cast("Any", InMemoryCache()),
    )

    task = asyncio.create_task(store.lease(PROVIDER))
    await started.wait()
    holder["row"] = LlmProviderCredential(
        id=uuid.uuid4(),
        provider_id=PROVIDER,
        auth_mode=AUTH_MODE_CHATGPT,
        token_enc=bundle("new-acct", is_stale=False).to_cipher_text(CIPHER),
        row_version=1,
    )
    release.set()

    leased = await task
    assert leased.access_token == "access-of-new-acct"
    assert holder["row"] is not None
    stored = TokenBundle.from_cipher_text(holder["row"].token_enc, CIPHER)
    assert stored is not None
    assert stored.access_token == "access-of-new-acct"


async def test_concurrent_initial_save_absorbs_unique_violation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证首次并发保存撞唯一约束时回退更新胜出记录。Args: monkeypatch。"""
    winning_row = LlmProviderCredential(
        id=uuid.uuid4(),
        provider_id=PROVIDER,
        auth_mode=AUTH_MODE_CHATGPT,
        token_enc=bundle("winner", is_stale=False).to_cipher_text(CIPHER),
        row_version=1,
    )
    calls = 0

    async def _find_for_update(
        _session: object, _provider_id: uuid.UUID
    ) -> Any:
        """首次返回空值、后续返回胜出记录。Args: _session, _provider_id。"""
        nonlocal calls
        calls += 1
        return None if calls == 1 else winning_row

    class _ConflictSession:
        """模拟首次插入时触发唯一约束冲突的会话。"""

        @asynccontextmanager
        async def begin_nested(self) -> AsyncGenerator[None]:
            """提供保存点上下文。"""
            yield None

        def add(self, _row: object) -> None:
            """忽略模拟新增操作。Args: _row。"""
            return None  # noqa: RET501

        async def flush(self) -> None:
            """抛出唯一约束完整性异常。"""
            raise IntegrityError("insert", {}, Exception("unique violation"))

    @asynccontextmanager
    async def _sessions() -> AsyncGenerator[Any]:
        """产出模拟冲突会话上下文。"""
        yield _ConflictSession()

    monkeypatch.setattr(
        crud.credential, "by_provider_for_update", _find_for_update
    )
    store = CredentialStore(
        sessions=_sessions,
        cipher=CIPHER,
        oauth=cast("Any", FakeOAuth()),
        cache=cast("Any", InMemoryCache()),
    )

    await store.save(
        PROVIDER,
        bundle("second-writer", is_stale=False),
        auth_mode=AUTH_MODE_CHATGPT,
        actor="tester",
    )

    saved = TokenBundle.from_cipher_text(winning_row.token_enc, CIPHER)
    assert saved is not None
    assert saved.access_token == "access-of-second-writer"
    assert winning_row.row_version == 2


async def test_initial_save_with_missing_provider_raises_not_found(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证供应商不存在导致外键冲突时抛出未找到异常。Args: monkeypatch。"""

    async def _never_found(_session: object, _provider_id: uuid.UUID) -> None:
        """始终返回空值以模拟未找到记录。Args: _session, _provider_id。"""
        return None  # noqa: RET501

    class _FkConflictSession:
        """模拟插入时触发外键约束冲突的会话。"""

        @asynccontextmanager
        async def begin_nested(self) -> AsyncGenerator[None]:
            """提供保存点上下文。"""
            yield None

        def add(self, _row: object) -> None:
            """忽略模拟新增操作。Args: _row。"""
            return None  # noqa: RET501

        async def flush(self) -> None:
            """抛出外键约束完整性异常。"""
            raise IntegrityError("insert", {}, Exception("fk violation"))

    @asynccontextmanager
    async def _sessions() -> AsyncGenerator[Any]:
        """产出模拟外键冲突会话上下文。"""
        yield _FkConflictSession()

    monkeypatch.setattr(crud.credential, "by_provider_for_update", _never_found)
    store = CredentialStore(
        sessions=_sessions,
        cipher=CIPHER,
        oauth=cast("Any", FakeOAuth()),
        cache=cast("Any", InMemoryCache()),
    )

    with pytest.raises(LlmProviderNotFound):
        await store.save(
            PROVIDER,
            bundle("orphan", is_stale=False),
            auth_mode=AUTH_MODE_CHATGPT,
            actor="tester",
        )

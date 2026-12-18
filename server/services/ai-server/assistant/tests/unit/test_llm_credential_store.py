"""登录态那一层里不碰库的几条。

守的是「一路供应商只许有一行」与「账号标识只留尾巴」——两条都是出了事才看得见
的：两行表现为「换了账号却没生效」，账号全量回给前端则是白白多摊了一份 PII。
"""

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

PROVIDER = uuid.UUID("0192f0aa-0000-7000-8000-000000000003")
LOCK_KEY = f"llm-credential-refresh:{PROVIDER}"
BACKOFF_KEY = f"llm-credential-refresh-rejected:{PROVIDER}"
ROW_VERSION_AFTER_ONE_FAILURE = 2
CIPHER = SecretCipher("k" * 32, label="test")


def bundle(refresh_token: str, *, is_stale: bool) -> TokenBundle:
    lifetime = dt.timedelta(hours=-1 if is_stale else 1)
    return TokenBundle(
        access_token=f"access-of-{refresh_token}",
        refresh_token=refresh_token,
        expires_at=dt.datetime.now(dt.UTC) + lifetime,
    )


@dataclass
class FakeOAuth:
    """记下拿哪张 refresh_token 换过；可选地按给定的错误失败。"""

    error: Exception | None = None
    used: list[str] = field(default_factory=list[str])

    async def refresh(self, refresh_token: str) -> TokenBundle:
        self.used.append(refresh_token)
        if self.error is not None:
            raise self.error
        return bundle(f"{refresh_token}-next", is_stale=False)


@dataclass
class RacingCache(InMemoryCache):
    """抢到锁的那一刻，库里已经被上一位持锁人写成了 `rotated`。"""

    row: Any = None
    rotated: TokenBundle | None = None

    async def set_if_absent(self, key: str, value: str, *, ttl_s: int) -> bool:
        if self.rotated is not None:
            self.row.token_enc = self.rotated.to_cipher_text(CIPHER)
        return await super().set_if_absent(key, value, ttl_s=ttl_s)


@asynccontextmanager
async def _session() -> AsyncGenerator[Any]:
    yield object()


def build_store(
    monkeypatch: pytest.MonkeyPatch,
    *,
    oauth: FakeOAuth,
    rotated: TokenBundle | None = None,
) -> tuple[CredentialStore, RacingCache]:
    """库里躺着一份过期令牌包的登录态读写面。"""
    row = LlmProviderCredential(
        provider_id=PROVIDER,
        token_enc=bundle("old", is_stale=True).to_cipher_text(CIPHER),
        row_version=1,
    )

    async def found(_session: object, _provider_id: uuid.UUID) -> Any:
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
    oauth = FakeOAuth()
    store, cache = build_store(
        monkeypatch, oauth=oauth, rotated=bundle("rotated", is_stale=False)
    )

    leased = await store.lease(PROVIDER)

    # ⚠ 拿已作废的 refresh_token 再刷一次，上游会拒，好好的登录被标成失效
    assert oauth.used == []
    assert leased.access_token == "access-of-rotated"
    assert LOCK_KEY not in cache.store


async def test_a_refresh_uses_the_token_read_under_the_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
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
    store, cache = build_store(monkeypatch, oauth=FakeOAuth(error=error))

    with pytest.raises(expected):
        await store.lease(PROVIDER)

    # ⚠ 锁留满 TTL 的话，上游恢复后这十几秒里所有人仍拿回过期令牌
    assert LOCK_KEY not in cache.store


async def test_a_rejected_refresh_is_not_retried_inside_the_backoff(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    oauth = FakeOAuth(error=LlmLoginRejected("作废了"))
    store, cache = build_store(monkeypatch, oauth=oauth)

    for _ in range(3):
        with pytest.raises(LlmCredentialStale):
            await store.lease(PROVIDER)

    # ⚠ 每次租用都拿废令牌打一次上游的话，消费方的每次调用都成了一次重放
    assert oauth.used == ["old"]
    assert cache.row.row_version == ROW_VERSION_AFTER_ONE_FAILURE
    assert cache.ttl_s[BACKOFF_KEY] == REFRESH_REJECTED_BACKOFF_S
    assert LOCK_KEY not in cache.store


async def test_a_rejected_refresh_is_retried_once_the_backoff_ends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    oauth = FakeOAuth(error=LlmLoginRejected("上游 503"))
    store, cache = build_store(monkeypatch, oauth=oauth)
    with pytest.raises(LlmCredentialStale):
        await store.lease(PROVIDER)

    await cache.delete(BACKOFF_KEY)
    oauth.error = None
    leased = await store.lease(PROVIDER)

    # ⚠ 上游的 429/5xx 也判成拒绝：按失败状态永久短路的话，这一路只能重新登录
    assert oauth.used == ["old", "old"]
    assert leased.access_token == "access-of-old-next"


async def test_a_login_made_inside_the_backoff_is_leased_at_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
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
    oauth = FakeOAuth(error=LlmLoginUpstreamUnavailable("连不上"))
    store, cache = build_store(monkeypatch, oauth=oauth)

    with pytest.raises(LlmLoginUpstreamUnavailable):
        await store.lease(PROVIDER)

    assert BACKOFF_KEY not in cache.store


def test_a_credential_row_belongs_to_one_provider_only() -> None:
    # 同一路两行的话，读到哪一行取决于排序，而「换了账号却没生效」最难查
    unique = {
        column.name
        for constraint in LlmProviderCredential.__table__.constraints
        for column in getattr(constraint, "columns", [])
        if constraint.__class__.__name__ == "UniqueConstraint"
    }
    assert "provider_id" in unique


def test_the_login_dies_with_the_provider_row() -> None:
    # 留着的话，下一个建出来的供应商可能撞上一行没人认领的登录态
    rules = {
        key.ondelete
        for key in LlmProviderCredential.__table__.foreign_key_constraints
    }
    assert rules == {"CASCADE"}


def test_an_account_label_keeps_only_its_tail() -> None:
    assert masked("acct_1234567890") == "…567890"
    # 本来就短的话不必再截，截了反而看不出是哪个号
    assert masked("abc") == "abc"
    assert masked(None) is None
    assert masked("") is None


async def test_forget_during_inflight_refresh_never_resurrects_credential(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """续期在途期间退出登录或删供应商，续期回写不得复活凭据或触发外键异常。"""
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
        return holder["row"]

    class _FakeSession:
        async def delete(self, _row: object) -> None:
            holder["row"] = None

    @asynccontextmanager
    async def _sessions() -> AsyncGenerator[Any]:
        yield _FakeSession()

    started = asyncio.Event()
    release = asyncio.Event()

    class _BlockingOAuth:
        async def refresh(self, _refresh_token: str) -> TokenBundle:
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
    """续期在途期间管理员重登新账号，续期回写不得以旧账号覆盖新凭据。"""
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
        return holder["row"]

    started = asyncio.Event()
    release = asyncio.Event()

    class _BlockingOAuth:
        async def refresh(self, _refresh_token: str) -> TokenBundle:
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
    # 模拟管理员重新登录（同 provider 替换凭据或注销后重建新行）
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
    """首次并发 save 撞唯一键时，在保存点回滚后转为更新胜出行。"""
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
        nonlocal calls
        calls += 1
        return None if calls == 1 else winning_row

    class _ConflictSession:
        @asynccontextmanager
        async def begin_nested(self) -> AsyncGenerator[None]:
            yield None

        def add(self, _row: object) -> None:
            return None

        async def flush(self) -> None:
            raise IntegrityError("insert", {}, Exception("unique violation"))

    @asynccontextmanager
    async def _sessions() -> AsyncGenerator[Any]:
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
    """首次 save 撞外键冲突（供应商刚被删）时转为领域 404 而非 500。"""

    async def _never_found(_session: object, _provider_id: uuid.UUID) -> None:
        return None

    class _FkConflictSession:
        @asynccontextmanager
        async def begin_nested(self) -> AsyncGenerator[None]:
            yield None

        def add(self, _row: object) -> None:
            return None

        async def flush(self) -> None:
            raise IntegrityError("insert", {}, Exception("fk violation"))

    @asynccontextmanager
    async def _sessions() -> AsyncGenerator[Any]:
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

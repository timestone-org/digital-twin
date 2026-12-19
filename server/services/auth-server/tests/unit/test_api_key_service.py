"""API 密钥的纯逻辑：明文形状、生成、可用性判定。

⚠ 本文件的第一条守的是一个只在部分密钥上复现的坑：密钥体由 `token_urlsafe`
生成，字母表里含下划线。解析时不限制切分次数，就会有一部分密钥一直认证失败，
而失败与否取决于随机字节——从现象反推不到原因。
"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.crud import api_key_crud
from auth_server.apps.auth.errors import TokenInvalid
from auth_server.apps.auth.models import KEY_TAG, ApiKey, User
from auth_server.apps.auth.services.api_key_service import (
    _TIMING_DECOY,
    ApiKeyService,
    looks_like_api_key,
    mint_key,
    parse_api_key,
)
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.apps.auth.services.identity import Identity, Operation
from lib.auth import PasswordHasher
from lib.cache import CacheLike
from lib.db import run_after_commit_hooks
from lib.testing import FrozenClock, InMemoryCache, UnavailableCache

NOW = datetime(2026, 8, 14, 9, 0, tzinfo=UTC)
TOUCH_INTERVAL_S = 60

# 与种子账号同参，理由见 conftest
HASHER = PasswordHasher()


def build_service(cache: CacheLike, clock: FrozenClock) -> ApiKeyService:
    return ApiKeyService(
        hasher=BoundedHasher(HASHER, max_concurrency=2, name="test"),
        cache=cache,
        clock=clock,
        verify_cache_ttl_s=60,
        touch_interval_s=TOUCH_INTERVAL_S,
    )


def test_a_secret_containing_underscores_still_parses_whole() -> None:
    parsed = parse_api_key(f"{KEY_TAG}_abcd1234_head_middle_tail")
    assert parsed == ("abcd1234", "head_middle_tail")


def test_minted_keys_round_trip_through_the_parser() -> None:
    # 随机字节里迟早会出现下划线，逐个断言一批而不是一枚
    for _ in range(64):
        minted = mint_key()
        assert parse_api_key(minted.plaintext) == (
            minted.prefix,
            minted.secret,
        )


def test_minted_keys_are_never_the_same_twice() -> None:
    minted = [mint_key().plaintext for _ in range(32)]
    assert len(set(minted)) == len(minted)


def test_a_jwt_is_not_mistaken_for_a_key() -> None:
    assert not looks_like_api_key("eyJhbGciOiJIUzI1NiJ9.e30.signature")
    assert looks_like_api_key(mint_key().plaintext)


def test_malformed_plaintext_is_rejected_rather_than_guessed() -> None:
    assert parse_api_key("dtk_only-two-parts") is None
    assert parse_api_key("other_abcd1234_secret") is None
    assert parse_api_key(f"{KEY_TAG}__secret") is None
    assert parse_api_key(f"{KEY_TAG}_abcd1234_") is None


def test_a_fresh_key_without_an_expiry_stays_usable() -> None:
    key = ApiKey(name="k", prefix="p", hashed_secret="h")
    assert key.is_usable(NOW)


def test_an_expired_key_is_not_usable() -> None:
    key = ApiKey(
        name="k",
        prefix="p",
        hashed_secret="h",
        expires_at=NOW - timedelta(seconds=1),
    )
    assert not key.is_usable(NOW)
    assert key.is_usable(NOW - timedelta(days=1))


def test_a_revoked_key_is_not_usable_even_before_its_expiry() -> None:
    key = ApiKey(
        name="k",
        prefix="p",
        hashed_secret="h",
        expires_at=NOW + timedelta(days=365),
        revoked_at=NOW - timedelta(days=1),
    )
    assert not key.is_usable(NOW)


def minted_row() -> tuple[ApiKey, str]:
    """一枚在内存里的密钥与它的明文。"""
    minted = mint_key()
    row = ApiKey(
        name="k",
        prefix=minted.prefix,
        hashed_secret=HASHER.hash(minted.secret),
    )
    return row, minted.plaintext


async def test_the_second_check_of_the_same_key_skips_the_hash() -> None:
    cache = InMemoryCache()
    service = build_service(cache, FrozenClock(NOW))
    row, plaintext = minted_row()
    _, secret = parse_api_key(plaintext) or ("", "")

    await service._assert_secret(row, secret=secret, raw=plaintext)
    assert cache.store  # 首次校验把结果记了下来
    # 换掉散列：命中缓存的那条路根本不该再碰它
    row.hashed_secret = "$argon2id$不是一个能用的散列"
    await service._assert_secret(row, secret=secret, raw=plaintext)


async def test_a_wrong_secret_never_reaches_the_cached_verdict() -> None:
    cache = InMemoryCache()
    service = build_service(cache, FrozenClock(NOW))
    row, plaintext = minted_row()
    _, secret = parse_api_key(plaintext) or ("", "")
    await service._assert_secret(row, secret=secret, raw=plaintext)

    # 缓存按「明文摘要」比对，伪造的明文摘要不同，只能落到 argon2 上
    with pytest.raises(TokenInvalid):
        await service._assert_secret(row, secret="forged", raw="dtk_x_forged")


async def test_an_unreachable_cache_degrades_to_hashing_not_to_refusing() -> (
    None
):
    # ⚠ 这一层是性能件。让它 fail-closed 等于 Redis 一抖，第三方系统就全线
    # 写不进值——而那正是这枚密钥要保障的链路
    service = build_service(UnavailableCache(), FrozenClock(NOW))
    row, plaintext = minted_row()
    _, secret = parse_api_key(plaintext) or ("", "")

    await service._assert_secret(row, secret=secret, raw=plaintext)

    # 缓存挂了不等于放行：错的密钥体照样被 argon2 拦下
    with pytest.raises(TokenInvalid):
        await service._assert_secret(row, secret="forged", raw=plaintext)


async def test_an_unreachable_cache_does_not_fail_a_revocation() -> None:
    # 吊销靠的是 revoked_at 那一列，清缓存只是顺手；让它抛就等于事务回滚，
    # 表现为「点了吊销、报错、密钥还活着」
    service = build_service(UnavailableCache(), FrozenClock(NOW))
    cleared = await service._forget(uuid.uuid4())
    assert cleared is None


def test_the_used_at_stamp_is_throttled_to_one_write_per_window() -> None:
    clock = FrozenClock(NOW)
    service = build_service(InMemoryCache(), clock)
    row = ApiKey(name="k", prefix="p", hashed_secret="h")

    service._touch(row, clock.current)
    first = row.last_used_at
    assert first == NOW

    service._touch(row, clock.advance(TOUCH_INTERVAL_S - 1))
    assert row.last_used_at == first

    service._touch(row, clock.advance(2))
    assert row.last_used_at != first


class _RecordingHasher:
    """记录 verify 调用时的口令、目标散列与会话占用状态。"""

    def __init__(self, *, open_sessions: list[int] | None = None) -> None:
        self.calls: list[tuple[str, str, int]] = []
        self._open_sessions = open_sessions

    async def verify(self, raw: str, hashed: str) -> bool:
        held = self._open_sessions[0] if self._open_sessions else 0
        self.calls.append((raw, hashed, held))
        return False


class _HookableSession:
    """支持 after_commit 钩子记录的最小假会话。"""

    def __init__(self) -> None:
        self.info: dict[str, object] = {}
        self.added: list[object] = []

    def add(self, item: object) -> None:
        self.added.append(item)

    async def flush(self) -> None:
        return None


@pytest.mark.parametrize("state", ["missing", "revoked", "expired"])
async def test_missing_or_inactive_prefix_runs_decoy_hash_in_both_paths(
    monkeypatch: pytest.MonkeyPatch, state: str
) -> None:
    """未知、已吊销或已过期前缀均须执行替代散列校验，避免时序侧信道。"""
    open_sessions = [0]
    recorder = _RecordingHasher(open_sessions=open_sessions)
    service = ApiKeyService(
        hasher=cast("BoundedHasher", recorder),
        cache=InMemoryCache(),
        clock=FrozenClock(NOW),
        verify_cache_ttl_s=60,
        touch_interval_s=TOUCH_INTERVAL_S,
    )
    row: ApiKey | None
    if state == "missing":
        row = None
    elif state == "revoked":
        row = ApiKey(
            id=uuid.uuid4(),
            user_id=uuid.uuid4(),
            name="revoked",
            prefix="deadbeef",
            hashed_secret="real-hash",
            revoked_at=NOW - timedelta(minutes=1),
        )
    else:
        row = ApiKey(
            id=uuid.uuid4(),
            user_id=uuid.uuid4(),
            name="expired",
            prefix="deadbeef",
            hashed_secret="real-hash",
            expires_at=NOW - timedelta(minutes=1),
        )

    async def fake_get_by_prefix(
        session: AsyncSession, prefix: str
    ) -> ApiKey | None:
        del session, prefix
        return row

    monkeypatch.setattr(api_key_crud, "get_by_prefix", fake_get_by_prefix)

    @asynccontextmanager
    async def sessions() -> AsyncIterator[AsyncSession]:
        open_sessions[0] += 1
        try:
            yield cast("AsyncSession", _HookableSession())
        finally:
            open_sessions[0] -= 1

    raw = f"{KEY_TAG}_deadbeef_probe-secret"
    with pytest.raises(TokenInvalid):
        await service.verify_detached(sessions, raw)
    assert recorder.calls == [("probe-secret", _TIMING_DECOY, 0)]

    recorder.calls.clear()
    with pytest.raises(TokenInvalid):
        await service._authenticate_row(
            cast("AsyncSession", _HookableSession()), raw
        )
    assert recorder.calls == [("probe-secret", _TIMING_DECOY, 0)]


async def test_revoke_defers_cache_delete_until_after_commit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """吊销不得在未提交数据库事务内执行 Redis DELETE，须延后到提交钩子。"""
    cache = InMemoryCache()
    service = build_service(cache, FrozenClock(NOW))
    key_id = uuid.uuid4()
    user_id = uuid.uuid4()
    cache_key = f"auth:apikey:verified:{key_id}"
    await cache.set_json(cache_key, "cached-digest", ttl_s=60)

    row = ApiKey(
        id=key_id,
        user_id=user_id,
        name="prod-key",
        prefix="abcd1234",
        hashed_secret="hashed",
        created_at=NOW,
    )
    owner = Identity(
        user=User(
            id=user_id,
            username="owner",
            email="owner@example.com",
            hashed_password="h",
            role_id=uuid.uuid4(),
            is_active=True,
        ),
        role_codes=frozenset(),
        direct_codes=frozenset(),
        builtin_codes=frozenset(),
    )
    operator = Identity(
        user=User(
            id=uuid.uuid4(),
            username="admin",
            email="admin@example.com",
            hashed_password="h",
            role_id=uuid.uuid4(),
            is_active=True,
        ),
        role_codes=frozenset({"user:manage"}),
        direct_codes=frozenset(),
        builtin_codes=frozenset({"user:manage"}),
    )

    async def fake_get(
        session: AsyncSession, entity_id: uuid.UUID
    ) -> ApiKey | None:
        del session, entity_id
        return row

    async def fake_load_owner(
        session: AsyncSession, target_id: uuid.UUID
    ) -> Identity | None:
        del session, target_id
        return owner

    monkeypatch.setattr(api_key_crud, "get", fake_get)
    monkeypatch.setattr(
        "auth_server.apps.auth.services.api_key_service.load_identity_by_id",
        fake_load_owner,
    )

    fake_session = _HookableSession()
    session = cast("AsyncSession", fake_session)
    result = await service.revoke(
        session, Operation(operator=operator), key_id=key_id
    )
    assert result.revoked_at == NOW
    # 事务尚未提交，缓存条目不得提前删除
    assert await cache.get_json(cache_key) == "cached-digest"
    # 提交后执行钩子才清理缓存
    await run_after_commit_hooks(session)
    assert await cache.get_json(cache_key) is None

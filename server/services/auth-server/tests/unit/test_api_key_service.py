"""验证 API 密钥的解析、生成、可用性判定、缓存降级与吊销提交契约。"""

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
    ApiKeyService,
    VerifiedApiKey,
    looks_like_api_key,
    mint_key,
    parse_api_key,
)
from auth_server.apps.auth.services.bounded_hasher import (
    TIMING_DECOY,
    BoundedHasher,
)
from auth_server.apps.auth.services.identity import Identity, Operation
from lib.auth import PasswordHasher
from lib.cache import CacheLike
from lib.db import run_after_commit_hooks
from lib.testing import FrozenClock, InMemoryCache, UnavailableCache

NOW = datetime(2026, 8, 14, 9, 0, tzinfo=UTC)  # 测试基准当前时间
TOUCH_INTERVAL_S = 60  # 最近使用时间写入节流间隔秒数
HASHER = PasswordHasher()  # 测试共用口令散列器


def build_service(cache: CacheLike, clock: FrozenClock) -> ApiKeyService:
    """构造用于单元测试的 API 密钥服务实例。

    Args: cache, clock。
    """
    return ApiKeyService(
        hasher=BoundedHasher(HASHER, max_concurrency=2, name="test"),
        cache=cache,
        clock=clock,
        verify_cache_ttl_s=60,
        touch_interval_s=TOUCH_INTERVAL_S,
    )


def test_a_secret_containing_underscores_still_parses_whole() -> None:
    """验证包含下划线的密钥体能够完整解析。"""
    parsed = parse_api_key(f"{KEY_TAG}_abcd1234_head_middle_tail")
    assert parsed == ("abcd1234", "head_middle_tail")


def test_minted_keys_round_trip_through_the_parser() -> None:
    """验证批量生成的密钥明文均可通过解析器无损还原。"""
    for _ in range(64):
        minted = mint_key()
        assert parse_api_key(minted.plaintext) == (
            minted.prefix,
            minted.secret,
        )


def test_minted_keys_are_never_the_same_twice() -> None:
    """验证连续生成的 API 密钥明文互不重复。"""
    minted = [mint_key().plaintext for _ in range(32)]
    assert len(set(minted)) == len(minted)


def test_a_jwt_is_not_mistaken_for_a_key() -> None:
    """验证 JWT 字符串不会被误判为 API 密钥。"""
    assert not looks_like_api_key("eyJhbGciOiJIUzI1NiJ9.e30.signature")
    assert looks_like_api_key(mint_key().plaintext)


def test_malformed_plaintext_is_rejected_rather_than_guessed() -> None:
    """验证格式非法的密钥明文会被拒绝解析。"""
    assert parse_api_key("dtk_only-two-parts") is None
    assert parse_api_key("other_abcd1234_secret") is None
    assert parse_api_key(f"{KEY_TAG}__secret") is None
    assert parse_api_key(f"{KEY_TAG}_abcd1234_") is None


def test_a_fresh_key_without_an_expiry_stays_usable() -> None:
    """验证未设置过期时间的新建密钥保持可用。"""
    key = ApiKey(name="k", prefix="p", hashed_secret="h")
    assert key.is_usable(NOW)


def test_an_expired_key_is_not_usable() -> None:
    """验证已过期的密钥判定为不可用。"""
    key = ApiKey(
        name="k",
        prefix="p",
        hashed_secret="h",
        expires_at=NOW - timedelta(seconds=1),
    )
    assert not key.is_usable(NOW)
    assert key.is_usable(NOW - timedelta(days=1))


def test_a_revoked_key_is_not_usable_even_before_its_expiry() -> None:
    """验证已吊销的密钥在过期前也判定为不可用。"""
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
        id=uuid.uuid4(),
        name="k",
        prefix=minted.prefix,
        hashed_secret=HASHER.hash(minted.secret),
    )
    return row, minted.plaintext


async def test_the_second_check_of_the_same_key_skips_the_hash() -> None:
    """验证同一密钥的重复校验命中缓存后跳过散列验证。"""
    cache = InMemoryCache()
    service = build_service(cache, FrozenClock(NOW))
    row, plaintext = minted_row()
    _, secret = parse_api_key(plaintext) or ("", "")

    await service._assert_secret_hash(
        row.id, row.hashed_secret, secret=secret, raw=plaintext
    )
    assert cache.store
    row.hashed_secret = "$argon2id$不是一个能用的散列"
    await service._assert_secret_hash(
        row.id, row.hashed_secret, secret=secret, raw=plaintext
    )


async def test_a_wrong_secret_never_reaches_the_cached_verdict() -> None:
    """验证伪造的密钥体不会误命中已有缓存结果。"""
    cache = InMemoryCache()
    service = build_service(cache, FrozenClock(NOW))
    row, plaintext = minted_row()
    _, secret = parse_api_key(plaintext) or ("", "")
    await service._assert_secret_hash(
        row.id, row.hashed_secret, secret=secret, raw=plaintext
    )

    with pytest.raises(TokenInvalid):
        await service._assert_secret_hash(
            row.id, row.hashed_secret, secret="forged", raw="dtk_x_forged"
        )


async def test_an_unreachable_cache_degrades_to_hashing_not_to_refusing() -> (
    None
):
    """验证缓存不可用时密钥校验仍正常回退并拒绝错误密钥。"""
    service = build_service(UnavailableCache(), FrozenClock(NOW))
    row, plaintext = minted_row()
    _, secret = parse_api_key(plaintext) or ("", "")

    await service._assert_secret_hash(
        row.id, row.hashed_secret, secret=secret, raw=plaintext
    )

    with pytest.raises(TokenInvalid):
        await service._assert_secret_hash(
            row.id, row.hashed_secret, secret="forged", raw=plaintext
        )


async def test_an_unreachable_cache_does_not_fail_a_revocation() -> None:
    """验证缓存不可用时清理密钥缓存不会抛出异常。"""
    service = build_service(UnavailableCache(), FrozenClock(NOW))
    cleared = await service._forget(uuid.uuid4())
    assert cleared is None


async def test_the_used_at_stamp_is_throttled_to_one_write_per_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证密钥最近使用时间戳在节流窗口内仅触发一次条件更新。

    Args: monkeypatch。
    """
    clock = FrozenClock(NOW)
    service = build_service(InMemoryCache(), clock)

    assert service._needs_touch(None, clock.current) is True
    assert (
        service._needs_touch(NOW, clock.advance(TOUCH_INTERVAL_S - 1)) is False
    )
    assert service._needs_touch(NOW, clock.advance(2)) is True

    recorded: list[tuple[uuid.UUID, datetime, datetime]] = []

    async def fake_touch_if_stale(
        session: AsyncSession,
        *,
        key_id: uuid.UUID,
        at: datetime,
        threshold: datetime,
    ) -> None:
        """记录条件更新时间调用参数。Args: session, key_id, at, threshold。"""
        del session
        recorded.append((key_id, at, threshold))

    monkeypatch.setattr(api_key_crud, "touch_if_stale", fake_touch_if_stale)
    fake_session = cast("AsyncSession", _HookableSession())
    key_id = uuid.uuid4()
    await service.touch_verified(
        fake_session,
        VerifiedApiKey(
            key_id=key_id,
            user_id=uuid.uuid4(),
            should_touch=False,
            verified_at=NOW,
        ),
    )
    assert recorded == []

    await service.touch_verified(
        fake_session,
        VerifiedApiKey(
            key_id=key_id,
            user_id=uuid.uuid4(),
            should_touch=True,
            verified_at=NOW,
        ),
    )
    assert recorded == [
        (key_id, NOW, NOW - timedelta(seconds=TOUCH_INTERVAL_S))
    ]


class _RecordingHasher:
    """记录 verify 调用时的口令、目标散列与会话占用状态。"""

    def __init__(self, *, open_sessions: list[int] | None = None) -> None:
        """初始化记录散列器。

        Args: open_sessions。
        """
        self.calls: list[tuple[str, str, int]] = []
        self._open_sessions = open_sessions

    async def verify(self, raw: str, hashed: str) -> bool:
        """记录校验参数并返回不匹配结果。

        Args: raw, hashed。
        """
        held = self._open_sessions[0] if self._open_sessions else 0
        self.calls.append((raw, hashed, held))
        return False


class _HookableSession:
    """支持 after_commit 钩子记录的最小假会话。"""

    def __init__(self) -> None:
        """初始化假会话的上下文与新增对象集合。"""
        self.info: dict[str, object] = {}
        self.added: list[object] = []

    def add(self, item: object) -> None:
        """记录待写入的对象。

        Args: item。
        """
        self.added.append(item)

    async def flush(self) -> None:
        """模拟异步刷新操作。"""
        return None  # noqa: RET501


@pytest.mark.parametrize("state", ["missing", "revoked", "expired"])
async def test_missing_or_inactive_prefix_runs_decoy_hash_in_both_paths(
    monkeypatch: pytest.MonkeyPatch, state: str
) -> None:
    """验证未知、已吊销或已过期前缀在两条校验路径上均执行替代校验。

    Args: monkeypatch, state。
    """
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
        """返回预置的密钥行。Args: session, prefix。"""
        del session, prefix
        return row

    monkeypatch.setattr(api_key_crud, "get_by_prefix", fake_get_by_prefix)

    @asynccontextmanager
    async def sessions() -> AsyncIterator[AsyncSession]:
        """提供假会话并跟踪活跃会话计数。"""
        open_sessions[0] += 1
        try:
            yield cast("AsyncSession", _HookableSession())
        finally:
            open_sessions[0] -= 1

    raw = f"{KEY_TAG}_deadbeef_probe-secret"
    with pytest.raises(TokenInvalid):
        await service.verify_detached(sessions, raw)
    assert recorder.calls == [("probe-secret", TIMING_DECOY, 0)]


async def test_revoke_defers_cache_delete_until_after_commit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证吊销在事务提交后再清理缓存。Args: monkeypatch。"""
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
        """返回预置的目标密钥行。Args: session, entity_id。"""
        del session, entity_id
        return row

    async def fake_load_owner(
        session: AsyncSession, target_id: uuid.UUID
    ) -> Identity | None:
        """返回预置的密钥所有者身份。Args: session, target_id。"""
        del session, target_id
        return owner

    monkeypatch.setattr(api_key_crud, "get", fake_get)

    fake_session = _HookableSession()
    session = cast("AsyncSession", fake_session)
    result = await service.revoke(
        session, Operation(operator=operator), key_id=key_id
    )
    assert result.revoked_at == NOW
    assert await cache.get_json(cache_key) == "cached-digest"
    await run_after_commit_hooks(session)
    assert await cache.get_json(cache_key) is None

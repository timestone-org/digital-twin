"""验证令牌签发、刷新轮换、防重放、撤销与缓存故障拒绝契约。"""

import asyncio
import uuid
from datetime import timedelta

import pytest

from auth_server.apps.auth.errors import RefreshTokenRejected, TokenInvalid
from auth_server.apps.auth.services.token_service import (
    TokenService,
    is_embed_session,
    parse_bearer,
    parse_subject_uuid,
)
from lib.auth import JwtCodec
from lib.errors import DependencyUnavailable
from lib.testing import InMemoryCache, UnavailableCache
from lib.utils.timeutils import utcnow

USER = uuid.UUID("00000000-0000-4000-8000-000000000001")  # 测试用户标识
CODEC = JwtCodec(  # 测试令牌编解码器
    signing_key="unit-secret-0123456789abcdef-0123456789",
    verification_keys=("unit-secret-0123456789abcdef-0123456789",),
    issuer="auth",
)


def make_service(cache: object) -> TokenService:
    """构造绑定指定缓存的令牌服务。

    Args: cache。
    """
    return TokenService(
        codec=CODEC, cache=cache, access_ttl_s=900, refresh_ttl_s=3600
    )


async def test_issued_access_token_decodes_to_the_subject() -> None:
    """验证签发的访问令牌可解析回原主体标识。"""
    service = make_service(InMemoryCache())
    pair = service.issue_pair(USER, now=utcnow())
    assert service.decode_access(pair.access_token).subject == str(USER)
    assert pair.expires_in_s == 900


def test_embed_access_keeps_the_access_type_and_carries_its_session_kind() -> (
    None
):
    """验证嵌入会话令牌保留访问类型并携带会话标识。"""
    service = make_service(InMemoryCache())
    issued = service.issue_embed_access(USER, now=utcnow())
    claims = service.decode_access(issued.access_token)
    assert claims.token_type == "access"
    assert is_embed_session(claims)
    assert issued.expires_in_s == 300


async def test_access_token_is_not_usable_as_refresh_token() -> None:
    """验证访问令牌不可用于刷新凭证消费。"""
    service = make_service(InMemoryCache())
    pair = service.issue_pair(USER, now=utcnow())
    with pytest.raises(TokenInvalid):
        await service.consume_refresh_grant(pair.access_token)


async def test_refresh_token_can_be_consumed_once() -> None:
    """验证刷新令牌首次消费返回对应主体标识。"""
    service = make_service(InMemoryCache())
    pair = service.issue_pair(USER, now=utcnow())
    grant = await service.consume_refresh_grant(pair.refresh_token)
    assert grant.user_id == USER


async def test_replaying_a_consumed_refresh_token_is_rejected() -> None:
    """验证重复消费已使用的刷新令牌会被拒绝。"""
    service = make_service(InMemoryCache())
    pair = service.issue_pair(USER, now=utcnow())
    await service.consume_refresh_grant(pair.refresh_token)
    with pytest.raises(RefreshTokenRejected):
        await service.consume_refresh_grant(pair.refresh_token)


class _YieldingCache(InMemoryCache):
    """在缓存操作后让出事件循环以模拟并发交错的测试缓存。"""

    async def exists(self, key: str) -> bool:
        """检查键是否存在并让出事件循环。

        Args: key。
        """
        found = await super().exists(key)
        await asyncio.sleep(0)
        return found

    async def set_if_absent(self, key: str, value: str, *, ttl_s: int) -> bool:
        """仅在键不存在时写入并让出事件循环。

        Args: key, value, ttl_s。
        """
        written = await super().set_if_absent(key, value, ttl_s=ttl_s)
        await asyncio.sleep(0)
        return written


async def test_concurrent_refreshes_of_one_token_let_only_one_through() -> None:
    """验证同一刷新令牌的并发消费仅放行一次。"""
    service = make_service(_YieldingCache())
    pair = service.issue_pair(USER, now=utcnow())
    outcomes = await asyncio.gather(
        service.consume_refresh_grant(pair.refresh_token),
        service.consume_refresh_grant(pair.refresh_token),
        return_exceptions=True,
    )
    assert (
        sum(
            not isinstance(outcome, BaseException) and outcome.user_id == USER
            for outcome in outcomes
        )
        == 1
    )
    assert sum(isinstance(o, RefreshTokenRejected) for o in outcomes) == 1


async def test_a_refresh_token_with_no_lifetime_left_is_invalid() -> None:
    """验证按当前时钟已到期的刷新令牌会被判定无效。"""
    service = make_service(InMemoryCache())
    pair = service.issue_pair(USER, now=utcnow())
    with pytest.raises(TokenInvalid):
        await service.consume_refresh_grant(
            pair.refresh_token, now=utcnow() + timedelta(hours=1)
        )


async def test_revoked_refresh_token_is_rejected() -> None:
    """验证已撤销的刷新令牌不可再被消费。"""
    service = make_service(InMemoryCache())
    pair = service.issue_pair(USER, now=utcnow())
    await service.revoke_refresh(pair.refresh_token)
    with pytest.raises(RefreshTokenRejected):
        await service.consume_refresh_grant(pair.refresh_token)


async def test_revoking_twice_is_harmless() -> None:
    """验证重复撤销同一刷新令牌保持幂等。"""
    cache = InMemoryCache()
    service = make_service(cache)
    pair = service.issue_pair(USER, now=utcnow())
    await service.revoke_refresh(pair.refresh_token)
    revoked = dict(cache.store)
    await service.revoke_refresh(pair.refresh_token)
    assert cache.store == revoked


async def test_revoking_garbage_is_a_no_op_so_logout_still_succeeds() -> None:
    """验证撤销非法令牌字符串时静默跳过。"""
    cache = InMemoryCache()
    await make_service(cache).revoke_refresh("not-a-token")
    assert cache.store == {}


async def test_refresh_fails_closed_when_cache_is_unreachable() -> None:
    """验证缓存不可达时拒绝消费刷新令牌。"""
    service = make_service(UnavailableCache())
    pair = make_service(InMemoryCache()).issue_pair(USER, now=utcnow())
    with pytest.raises(DependencyUnavailable):
        await service.consume_refresh_grant(pair.refresh_token)


def test_parse_subject_uuid_validates_subject_format() -> None:
    """验证令牌主体解析函数接受合法 UUID 并拒绝非法文本。"""
    assert parse_subject_uuid(str(USER)) == USER
    with pytest.raises(TokenInvalid, match="合法标识"):
        parse_subject_uuid("not-a-uuid")


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        ("Bearer abc", "abc"),
        ("bearer abc", "abc"),
        ("BEARER  abc ", "abc"),
        ("Basic abc", None),
        ("Bearer   ", None),
        ("", None),
        (None, None),
    ],
    ids=[
        "canonical",
        "lowercase",
        "extra-spaces",
        "wrong-scheme",
        "blank-token",
        "empty",
        "missing",
    ],
)
def test_bearer_parsing(header: str | None, expected: str | None) -> None:
    """验证 Bearer 认证头解析逻辑。

    Args: header, expected。
    """
    assert parse_bearer(header) == expected


async def test_revocation_generation_is_only_in_the_refresh_credential() -> (
    None
):
    """验证账号撤销代次仅携带于刷新凭证并用于代次校验。"""
    service = make_service(InMemoryCache())
    current = uuid.uuid4()
    pair = service.issue_pair(USER, generation=current)
    assert (
        "refresh_generation"
        not in service.decode_access(pair.access_token).extra
    )
    grant = await service.consume_refresh_grant(pair.refresh_token)
    grant.require_generation(current)
    with pytest.raises(TokenInvalid, match="密码已变更"):
        grant.require_generation(uuid.uuid4())


async def test_invalid_refresh_generation_shape_cannot_renew() -> None:
    """验证格式非法的撤销代次凭证会被拒绝续期。"""
    service = make_service(InMemoryCache())
    token, _ = CODEC.issue(
        subject=str(USER),
        token_type="refresh",
        ttl_s=900,
        extra={"refresh_generation": 7},
    )
    with pytest.raises(TokenInvalid, match="账号代次无效"):
        await service.consume_refresh_grant(token)

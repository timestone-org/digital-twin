"""提供访问令牌与刷新令牌的签发、校验、一次性消费与吊销能力。"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from auth_server.apps.auth.errors import (
    RefreshTokenRejected,
    TokenInvalid,
)
from lib.auth import JwtCodec, TokenClaims, TokenError
from lib.cache import CacheLike
from lib.utils.timeutils import utcnow

ACCESS_TYPE = "access"  # 访问令牌类型
REFRESH_TYPE = "refresh"  # 刷新令牌类型
SESSION_KIND_CLAIM = "session_kind"  # 会话类别声明键
EMBED_SESSION_KIND = "embed"  # 嵌入会话类别标识
EMBED_ACCESS_TTL_S = 300  # 嵌入访问令牌有效期秒数
_REFRESH_GENERATION_CLAIM = "refresh_generation"  # 刷新代次声明键
_REVOKED_PREFIX = "auth:refresh:revoked:"  # 刷新令牌吊销键前缀
_REVOKED_MARK = "true"  # 刷新令牌吊销占位值
_BEARER_PREFIX = "bearer "  # Bearer 认证头前缀


def parse_bearer(authorization: str | None) -> str | None:
    """从认证请求头提取 Bearer 令牌，缺失或格式不符时返回空值。

    Args: authorization。
    """
    if not authorization:
        return None
    if not authorization.lower().startswith(_BEARER_PREFIX):
        return None
    return authorization[len(_BEARER_PREFIX) :].strip() or None


@dataclass(frozen=True)
class TokenPair:
    """表示成对签发的访问令牌、刷新令牌及有效期。"""

    access_token: str
    refresh_token: str
    expires_in_s: int


@dataclass(frozen=True)
class RefreshGrant:
    """表示刷新令牌对应的账号标识与代次信息。"""

    user_id: uuid.UUID
    generation: str | None

    def require_generation(self, current: uuid.UUID | None) -> None:
        """校验刷新代次与账号当前代次是否一致。

        Args: current。
        """
        if self.generation != (str(current) if current is not None else None):
            raise TokenInvalid("密码已变更，请重新登录")


@dataclass(frozen=True)
class AccessToken:
    """表示单枚访问令牌及其有效期。"""

    access_token: str
    expires_in_s: int


@dataclass(frozen=True)
class TokenService:
    """管理访问令牌与刷新令牌的完整生命周期。"""

    codec: JwtCodec
    cache: CacheLike
    access_ttl_s: int
    refresh_ttl_s: int

    def issue_pair(
        self,
        user_id: uuid.UUID,
        *,
        generation: uuid.UUID | None = None,
        now: datetime | None = None,
    ) -> TokenPair:
        """为指定用户签发一对新的访问令牌与刷新令牌。

        Args: user_id, generation, now。
        """
        moment = now or utcnow()
        access, _ = self.codec.issue(
            subject=str(user_id),
            token_type=ACCESS_TYPE,
            ttl_s=self.access_ttl_s,
            now=moment,
        )
        refresh, _ = self.codec.issue(
            subject=str(user_id),
            token_type=REFRESH_TYPE,
            ttl_s=self.refresh_ttl_s,
            extra=(
                {_REFRESH_GENERATION_CLAIM: str(generation)}
                if generation is not None
                else None
            ),
            now=moment,
        )
        return TokenPair(
            access_token=access,
            refresh_token=refresh,
            expires_in_s=self.access_ttl_s,
        )

    def issue_embed_access(
        self,
        user_id: uuid.UUID,
        *,
        now: datetime | None = None,
    ) -> AccessToken:
        """为指定用户签发无刷新能力的嵌入访问令牌。

        Args: user_id, now。
        """
        token, _ = self.codec.issue(
            subject=str(user_id),
            token_type=ACCESS_TYPE,
            ttl_s=EMBED_ACCESS_TTL_S,
            extra={SESSION_KIND_CLAIM: EMBED_SESSION_KIND},
            now=now or utcnow(),
        )
        return AccessToken(access_token=token, expires_in_s=EMBED_ACCESS_TTL_S)

    def decode_access(self, token: str) -> TokenClaims:
        """校验并解析访问令牌。

        Args: token。
        """
        try:
            return self.codec.decode(token, expected_type=ACCESS_TYPE)
        except TokenError as error:
            raise TokenInvalid("令牌无效或已过期") from error

    async def consume_refresh(
        self, token: str, *, now: datetime | None = None
    ) -> uuid.UUID:
        """校验并一次性消费刷新令牌，返回所属用户 ID。

        Args: token, now。
        """
        return (await self.consume_refresh_grant(token, now=now)).user_id

    async def consume_refresh_grant(
        self, token: str, *, now: datetime | None = None
    ) -> RefreshGrant:
        """校验并一次性消费刷新令牌，返回刷新凭据。

        Args: token, now。
        """
        try:
            claims = self.codec.decode(token, expected_type=REFRESH_TYPE)
        except TokenError as error:
            raise TokenInvalid("刷新令牌无效或已过期") from error
        remaining = _remaining_s(claims, now=now or utcnow())
        if remaining <= 0:
            raise TokenInvalid("刷新令牌无效或已过期")
        if not await self.cache.set_if_absent(
            _key(claims.token_id), _REVOKED_MARK, ttl_s=remaining
        ):
            raise RefreshTokenRejected(
                "刷新令牌已失效，请重新登录",
                context={"token_id": claims.token_id},
            )
        generation = claims.extra.get(_REFRESH_GENERATION_CLAIM)
        if generation is not None and not isinstance(generation, str):
            raise TokenInvalid("刷新令牌的账号代次无效")
        return RefreshGrant(_subject_uuid(claims), generation)

    async def revoke_refresh(
        self, token: str, *, now: datetime | None = None
    ) -> None:
        """吊销指定刷新令牌，重复或无效调用视为成功。

        Args: token, now。
        """
        try:
            claims = self.codec.decode(token, expected_type=REFRESH_TYPE)
        except TokenError:
            return
        await self._revoke(claims, now=now or utcnow())

    async def _revoke(self, claims: TokenClaims, *, now: datetime) -> None:
        """按剩余有效期将刷新令牌写入吊销名单。

        Args: claims, now。
        """
        remaining = _remaining_s(claims, now=now)
        if remaining <= 0:
            return
        await self.cache.set_json(_key(claims.token_id), True, ttl_s=remaining)


def _remaining_s(claims: TokenClaims, *, now: datetime) -> int:
    """计算令牌距过期时刻的剩余秒数。

    Args: claims, now。
    """
    return int((claims.expires_at - now).total_seconds())


def _key(token_id: str) -> str:
    """构造刷新令牌吊销记录的缓存键。

    Args: token_id。
    """
    return f"{_REVOKED_PREFIX}{token_id}"


def _subject_uuid(claims: TokenClaims) -> uuid.UUID:
    """将令牌主体声明解析为用户 UUID。

    Args: claims。
    """
    try:
        return uuid.UUID(claims.subject)
    except ValueError as error:
        raise TokenInvalid("令牌主体不是合法标识") from error


def is_embed_session(claims: TokenClaims) -> bool:
    """判断访问令牌是否属于嵌入会话。

    Args: claims。
    """
    return claims.extra.get(SESSION_KIND_CLAIM) == EMBED_SESSION_KIND

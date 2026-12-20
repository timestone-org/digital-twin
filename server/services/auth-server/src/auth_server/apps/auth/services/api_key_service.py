"""提供 API 密钥的生成、校验、签发、查询与吊销业务能力。"""

import asyncio
import hashlib
import secrets
import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.catalog import USER_MANAGE
from auth_server.apps.auth.crud import api_key_crud
from auth_server.apps.auth.crud.api_key import DEFAULT_ORDER
from auth_server.apps.auth.errors import TokenInvalid
from auth_server.apps.auth.models import KEY_TAG, PREFIX_LENGTH, ApiKey
from auth_server.apps.auth.schemas import (
    ApiKeyCreateIn,
    ApiKeyFilters,
    ApiKeyOut,
    ApiKeySecretOut,
)
from auth_server.apps.auth.services.audit import (
    ACTION_API_KEY_ISSUED,
    ACTION_API_KEY_REVOKED,
    Change,
    Entry,
    record,
)
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.apps.auth.services.grant_service import lock_operator_for_write
from auth_server.apps.auth.services.guards import assert_target_not_higher
from auth_server.apps.auth.services.identity import (
    Identity,
    Operation,
    load_identity_by_id,
)
from auth_server.apps.auth.services.presenters import to_api_key_out
from lib.cache import CacheLike
from lib.db import after_commit
from lib.errors import DependencyUnavailable, NotFound
from lib.logging import get_logger
from lib.utils.timeutils import Clock, to_utc
from lib.web import Page, PageParams

_logger = get_logger("auth.api_key")

TARGET_TYPE = "api_key"  # 审计目标类型

_SEPARATOR = "_"  # 密钥明文分隔符
_SEGMENTS = 3  # 密钥明文分段数
_SECRET_BYTES = 32  # 密钥体随机字节长度
_CACHE_PREFIX = "auth:apikey:verified:"  # 校验结果缓存键前缀
_TIMING_DECOY = (  # 无效密钥时用于平衡校验耗时的占位值
    "$argon2id$v=19$m=65536,t=3,p=4$"
    "AAAAAAAAAAAAAAAAAAAAAA$0000000000000000000000000000000"
)

SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]


@dataclass(frozen=True)
class VerifiedApiKey:
    """表示已校验通过的 API 密钥身份快照。"""

    key_id: uuid.UUID
    user_id: uuid.UUID
    should_touch: bool
    verified_at: datetime


@dataclass(frozen=True)
class MintedKey:
    """表示新生成的 API 密钥及其明文信息。"""

    prefix: str
    secret: str
    plaintext: str


def looks_like_api_key(raw: str) -> bool:
    """判断给定令牌是否符合 API 密钥格式。

    Args: raw。
    """
    return raw.startswith(f"{KEY_TAG}{_SEPARATOR}")


def parse_api_key(raw: str) -> tuple[str, str] | None:
    """解析 API 密钥明文的前缀与密钥体。

    Args: raw。
    """
    parts = raw.split(_SEPARATOR, _SEGMENTS - 1)
    if len(parts) != _SEGMENTS or parts[0] != KEY_TAG:
        return None
    prefix, secret = parts[1], parts[2]
    if not prefix or not secret:
        return None
    return prefix, secret


def mint_key() -> MintedKey:
    """生成一枚包含前缀、密钥体与完整明文的新 API 密钥。"""
    prefix = secrets.token_hex(PREFIX_LENGTH // 2)
    secret = secrets.token_urlsafe(_SECRET_BYTES)
    return MintedKey(
        prefix=prefix,
        secret=secret,
        plaintext=f"{KEY_TAG}{_SEPARATOR}{prefix}{_SEPARATOR}{secret}",
    )


async def list_keys(
    session: AsyncSession,
    *,
    filters: ApiKeyFilters,
    page: PageParams,
    now: datetime,
) -> Page[ApiKeyOut]:
    """分页查询 API 密钥列表。

    Args: session, filters, page, now。
    """
    rows, total = await api_key_crud.list_page(
        session,
        statement=api_key_crud.build_query(
            user_id=filters.user_id,
            should_include_revoked=filters.should_include_revoked,
        ).order_by(*DEFAULT_ORDER),
        offset=page.offset,
        limit=page.size,
    )
    return Page[ApiKeyOut](
        items=[to_api_key_out(row, now=now) for row in rows],
        page=page.page,
        size=page.size,
        total=total,
    )


@dataclass(frozen=True)
class ApiKeyService:
    """提供 API 密钥的签发、认证与吊销服务。"""

    hasher: BoundedHasher
    cache: CacheLike
    clock: Clock
    verify_cache_ttl_s: int
    touch_interval_s: int
    verify_cache_timeout_s: float = 0.12

    async def authenticate(self, session: AsyncSession, raw: str) -> uuid.UUID:
        """校验 API 密钥并返回其归属用户标识。

        Args: session, raw。
        """
        row, now = await self._authenticate_row(session, raw)
        self._touch(row, now)
        return row.user_id

    async def verify_detached(
        self, sessions: SessionFactory, raw: str
    ) -> VerifiedApiKey:
        """校验 API 密钥并返回脱离会话的验证快照。

        Args: sessions, raw。
        """
        parsed = parse_api_key(raw)
        if parsed is None:
            raise TokenInvalid("API 密钥无效或已失效")
        snapshot: tuple[uuid.UUID, uuid.UUID, str, bool] | None = None
        async with sessions() as session:
            row = await api_key_crud.get_by_prefix(session, parsed[0])
            now = self.clock()
            if row is not None and row.is_usable(now):
                snapshot = (
                    row.id,
                    row.user_id,
                    row.hashed_secret,
                    self._needs_touch(row.last_used_at, now),
                )
        if snapshot is None:
            await self.hasher.verify(parsed[1], _TIMING_DECOY)
            raise TokenInvalid("API 密钥无效或已失效")
        key_id, user_id, hashed_secret, should_touch = snapshot
        await self._assert_secret_hash(
            key_id, hashed_secret, secret=parsed[1], raw=raw
        )
        return VerifiedApiKey(
            key_id=key_id,
            user_id=user_id,
            should_touch=should_touch,
            verified_at=now,
        )

    async def touch_verified(
        self, session: AsyncSession, verified: VerifiedApiKey
    ) -> None:
        """按节流策略更新已验证密钥的最近使用时间。

        Args: session, verified。
        """
        if not verified.should_touch:
            return
        row = await api_key_crud.get(session, verified.key_id)
        if row is not None:
            self._touch(row, verified.verified_at)

    async def _authenticate_row(
        self, session: AsyncSession, raw: str
    ) -> tuple[ApiKey, datetime]:
        """校验 API 密钥并返回对应密钥记录与校验时刻。

        Args: session, raw。
        """
        parsed = parse_api_key(raw)
        if parsed is None:
            raise TokenInvalid("API 密钥无效或已失效")
        row = await api_key_crud.get_by_prefix(session, parsed[0])
        now = self.clock()
        if row is None or not row.is_usable(now):
            await self.hasher.verify(parsed[1], _TIMING_DECOY)
            raise TokenInvalid("API 密钥无效或已失效")
        await self._assert_secret(row, secret=parsed[1], raw=raw)
        return row, now

    async def issue_with_sessions(
        self,
        sessions: SessionFactory,
        operation: Operation,
        *,
        payload: ApiKeyCreateIn,
    ) -> ApiKeySecretOut:
        """通过会话工厂为指定用户签发新的 API 密钥。

        Args: sessions, operation, payload。
        """
        minted = mint_key()
        hashed_secret = await self.hasher.hash(minted.secret)
        async with sessions() as session:
            return await self._persist_issued(
                session,
                operation,
                payload=payload,
                minted=minted,
                hashed_secret=hashed_secret,
            )

    async def issue(
        self,
        session: AsyncSession,
        operation: Operation,
        *,
        payload: ApiKeyCreateIn,
    ) -> ApiKeySecretOut:
        """为指定用户签发新的 API 密钥。

        Args: session, operation, payload。
        """
        minted = mint_key()
        hashed_secret = await self.hasher.hash(minted.secret)
        return await self._persist_issued(
            session,
            operation,
            payload=payload,
            minted=minted,
            hashed_secret=hashed_secret,
        )

    async def _persist_issued(
        self,
        session: AsyncSession,
        operation: Operation,
        *,
        payload: ApiKeyCreateIn,
        minted: MintedKey,
        hashed_secret: str,
    ) -> ApiKeySecretOut:
        """校验签发权限并持久化新签发的 API 密钥与审计记录。

        Args: session, operation, payload, minted, hashed_secret。
        """
        operator = await lock_operator_for_write(
            session, operation.operator.user.id, USER_MANAGE
        )
        operation = replace(operation, operator=operator)
        owner = await self._require_owner(session, payload.user_id)
        assert_target_not_higher(
            operator_codes=operator.codes,
            target_codes=owner.codes,
            is_super=operator.is_super,
            action="签发 API 密钥",
        )
        now = self.clock()
        row = ApiKey(
            user_id=owner.user.id,
            name=payload.name,
            prefix=minted.prefix,
            hashed_secret=hashed_secret,
            expires_at=_expiry(now, payload.expires_in_days),
            issued_by=operator.user.id,
        )
        session.add(row)
        await session.flush()
        _audit(session, operation, ACTION_API_KEY_ISSUED, row)
        _logger.info("api_key_issued", "", key_id=str(row.id))
        return ApiKeySecretOut(
            api_key=to_api_key_out(row, now=now), secret=minted.plaintext
        )

    async def revoke(
        self,
        session: AsyncSession,
        operation: Operation,
        *,
        key_id: uuid.UUID,
    ) -> ApiKeyOut:
        """吊销指定 API 密钥并保留记录。

        Args: session, operation, key_id。
        """
        row = await api_key_crud.get(session, key_id)
        if row is None:
            raise NotFound("API 密钥不存在")
        owner = await self._require_owner(session, row.user_id)
        assert_target_not_higher(
            operator_codes=operation.operator.codes,
            target_codes=owner.codes,
            is_super=operation.operator.is_super,
            action="吊销 API 密钥",
        )
        now = self.clock()
        if row.revoked_at is None:
            row.revoked_at = now
            await session.flush()
            _audit(session, operation, ACTION_API_KEY_REVOKED, row)
            _logger.info("api_key_revoked", "", key_id=str(row.id))
        self._forget_after_commit(session, row.id)
        return to_api_key_out(row, now=now)

    def _forget_after_commit(
        self, session: AsyncSession, key_id: uuid.UUID
    ) -> None:
        """在事务提交后清理密钥校验记录。

        Args: session, key_id。
        """

        async def forget() -> None:
            """清理对应密钥的校验记录。"""
            await self._forget(key_id)

        after_commit(session, forget)

    async def _assert_secret(
        self, row: ApiKey, *, secret: str, raw: str
    ) -> None:
        """校验密钥记录对应的密钥体是否有效。

        Args: row, secret, raw。
        """
        await self._assert_secret_hash(
            row.id, row.hashed_secret, secret=secret, raw=raw
        )

    async def _assert_secret_hash(
        self, key_id: uuid.UUID, hashed_secret: str, *, secret: str, raw: str
    ) -> None:
        """校验密钥体是否与散列值匹配。

        Args: key_id, hashed_secret, secret, raw。
        """
        digest = _digest(raw)
        cached, is_cache_available = await self._recall(key_id)
        if cached == digest:
            return
        if not await self.hasher.verify(secret, hashed_secret):
            raise TokenInvalid("API 密钥无效或已失效")
        if is_cache_available:
            await self._remember(key_id, digest)

    async def _recall(self, key_id: uuid.UUID) -> tuple[str | None, bool]:
        """读取已记录的密钥校验摘要及可用状态。

        Args: key_id。
        """
        try:
            async with asyncio.timeout(self.verify_cache_timeout_s):
                cached = await self.cache.get_json(_cache_key(key_id))
        except (DependencyUnavailable, TimeoutError):
            _logger.warning("api_key_cache_unavailable", "退回逐次散列校验")
            return None, False
        return (cached if isinstance(cached, str) else None), True

    async def _remember(self, key_id: uuid.UUID, digest: str) -> None:
        """记录密钥校验通过后的摘要。

        Args: key_id, digest。
        """
        try:
            async with asyncio.timeout(self.verify_cache_timeout_s):
                await self.cache.set_json(
                    _cache_key(key_id), digest, ttl_s=self.verify_cache_ttl_s
                )
        except (DependencyUnavailable, TimeoutError):
            _logger.warning("api_key_cache_unavailable", "校验结果未能缓存")

    async def _forget(self, key_id: uuid.UUID) -> None:
        """删除指定密钥的校验记录。

        Args: key_id。
        """
        try:
            async with asyncio.timeout(self.verify_cache_timeout_s):
                await self.cache.delete(_cache_key(key_id))
        except (DependencyUnavailable, TimeoutError):
            _logger.warning("api_key_cache_unavailable", "吊销未能清缓存")

    def _needs_touch(self, last: datetime | None, now: datetime) -> bool:
        """判断指定密钥是否需要更新最近使用时间。

        Args: last, now。
        """
        if last is None:
            return True
        return (now - to_utc(last)).total_seconds() >= self.touch_interval_s

    def _touch(self, row: ApiKey, now: datetime) -> None:
        """按节流间隔更新密钥的最近使用时间。

        Args: row, now。
        """
        if not self._needs_touch(row.last_used_at, now):
            return
        row.last_used_at = now

    @staticmethod
    async def _require_owner(
        session: AsyncSession, user_id: uuid.UUID
    ) -> Identity:
        """查询密钥归属用户身份，不存在时抛出未找到错误。

        Args: session, user_id。
        """
        owner = await load_identity_by_id(session, user_id)
        if owner is None:
            raise NotFound("用户不存在")
        return owner


def _expiry(now: datetime, days: int | None) -> datetime | None:
    """根据生效天数计算密钥过期时间。Args: now, days。"""
    return None if days is None else now + timedelta(days=days)


def _digest(raw: str) -> str:
    """计算密钥明文的摘要值。Args: raw。"""
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _cache_key(key_id: uuid.UUID) -> str:
    """构造指定密钥的校验缓存键。Args: key_id。"""
    return f"{_CACHE_PREFIX}{key_id}"


def _audit(
    session: AsyncSession, operation: Operation, action: str, key: ApiKey
) -> None:
    """为 API 密钥变更写入审计记录。Args: session, operation, action, key。"""
    record(
        session,
        Entry(
            actor=operation.operator.user,
            action=action,
            target_type=TARGET_TYPE,
            target_id=str(key.id),
            change=Change(
                after={
                    "name": key.name,
                    "prefix": key.prefix,
                    "user_id": str(key.user_id),
                    "expires_at": _iso(key.expires_at),
                    "revoked_at": _iso(key.revoked_at),
                }
            ),
            source_ip=operation.source_ip,
        ),
    )


def _iso(value: datetime | None) -> str | None:
    """将时间格式化为 UTC ISO 字符串。Args: value。"""
    return None if value is None else to_utc(value).isoformat()

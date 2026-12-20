"""订阅账号登录凭据的查询、保存、清除与按需续期服务。"""

import asyncio
import datetime as dt
import secrets
import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.enums import AUTH_MODE_CHATGPT
from ai_server.apps.llm_providers.errors import (
    LlmCredentialNotFound,
    LlmCredentialStale,
    LlmLoginRejected,
    LlmProviderNotFound,
)
from ai_server.apps.llm_providers.models import LlmProviderCredential
from ai_server.apps.llm_providers.services.oauth_client import OAuthClient
from ai_server.apps.llm_providers.services.tokens import TokenBundle
from lib.cache import CacheLike
from lib.crypto import SecretCipher
from lib.logging import get_logger

_logger = get_logger("platform.llm_providers.credential")

SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]

REFRESH_SKEW_S = 300  # 过期前触发续期的提前量（秒）
REFRESH_LOCK_TTL_S = 15  # 续期互斥锁存活时间（秒）
REFRESH_REJECTED_BACKOFF_S = 60  # 续期被拒后的退避时间（秒）
REFRESH_WAIT_S = 1.0  # 等待续期完成的重试间隔（秒）
ACCOUNT_TAIL_CHARS = 6  # 账号标识脱敏保留尾部字符数
# 凭据失效时提示重新登录的文案
_RELOGIN_HINT = "这一路订阅账号的登录已失效，去模型管理页重新登录一次"


@dataclass(frozen=True)
class LeasedToken:
    """下发给消费方的访问令牌信息。"""

    access_token: str
    expires_at: dt.datetime
    account_id: str | None
    plan_type: str | None


@dataclass(frozen=True)
class CredentialStatus:
    """面向管理界面的账号登录状态摘要。"""

    provider_id: uuid.UUID
    is_connected: bool
    account_label: str | None = None
    plan_label: str | None = None
    expires_at: dt.datetime | None = None
    last_refresh_at: dt.datetime | None = None
    last_error: str | None = None


class CredentialStore:
    """管理供应商订阅账号登录凭据的生命周期。"""

    def __init__(
        self,
        *,
        sessions: SessionFactory,
        cipher: SecretCipher,
        oauth: OAuthClient,
        cache: CacheLike,
    ) -> None:
        """初始化凭据存储服务。Args: sessions, cipher, oauth, cache。"""
        self._sessions = sessions
        self._cipher = cipher
        self._oauth = oauth
        self._cache = cache

    async def status(self, provider_id: uuid.UUID) -> CredentialStatus:
        """查询供应商当前的登录状态。Args: provider_id。"""
        async with self._sessions() as session:
            row = await crud.credential.by_provider(session, provider_id)
            if row is None:
                return CredentialStatus(
                    provider_id=provider_id, is_connected=False
                )
            return CredentialStatus(
                provider_id=provider_id,
                is_connected=True,
                account_label=row.account_label,
                plan_label=row.plan_label,
                expires_at=row.expires_at,
                last_refresh_at=row.last_refresh_at,
                last_error=row.last_error,
            )

    async def save(
        self,
        provider_id: uuid.UUID,
        bundle: TokenBundle,
        *,
        auth_mode: str,
        actor: str | None,
    ) -> None:
        """保存或覆盖供应商的登录凭据。

        Args: provider_id, bundle, auth_mode, actor。
        """
        async with self._sessions() as session:
            row = await crud.credential.by_provider_for_update(
                session, provider_id
            )
            if row is not None:
                _apply(
                    row,
                    bundle,
                    cipher=self._cipher,
                    auth_mode=auth_mode,
                    actor=actor,
                )
            else:
                await self._insert_or_update(
                    session,
                    provider_id,
                    bundle,
                    auth_mode=auth_mode,
                    actor=actor,
                )
        await self._cache.delete(_backoff_key(provider_id))

    async def _insert_or_update(
        self,
        session: AsyncSession,
        provider_id: uuid.UUID,
        bundle: TokenBundle,
        *,
        auth_mode: str,
        actor: str | None,
    ) -> None:
        """写入新凭据或在冲突时更新已有记录。

        Args: session, provider_id, bundle, auth_mode, actor。
        """
        fresh_row = LlmProviderCredential(
            provider_id=provider_id, auth_mode=auth_mode
        )
        _apply(
            fresh_row,
            bundle,
            cipher=self._cipher,
            auth_mode=auth_mode,
            actor=actor,
        )
        try:
            async with session.begin_nested():
                crud.credential.add(session, fresh_row)
                await session.flush()
        except IntegrityError as error:
            existing = await crud.credential.by_provider_for_update(
                session, provider_id
            )
            if existing is None:
                raise LlmProviderNotFound("这一路模型供应商不存在") from error
            _apply(
                existing,
                bundle,
                cipher=self._cipher,
                auth_mode=auth_mode,
                actor=actor,
            )

    async def forget(self, provider_id: uuid.UUID) -> bool:
        """清除供应商登录凭据并返回此前是否存在。Args: provider_id。"""
        async with self._sessions() as session:
            row = await crud.credential.by_provider_for_update(
                session, provider_id
            )
            if row is None:
                deleted = False
            else:
                await session.delete(row)
                deleted = True
        await self._cache.delete(_backoff_key(provider_id))
        return deleted

    async def lease(self, provider_id: uuid.UUID) -> LeasedToken:
        """获取可用访问令牌，临期时自动续期。Args: provider_id。"""
        bundle, _, _ = await self._bundle_with_version(provider_id)
        if bundle.is_stale(skew_s=REFRESH_SKEW_S):
            bundle = await self._refreshed(provider_id, bundle)
        return LeasedToken(
            access_token=bundle.access_token,
            expires_at=bundle.expires_at,
            account_id=bundle.account_id,
            plan_type=bundle.plan_type,
        )

    async def _bundle_with_version(
        self, provider_id: uuid.UUID
    ) -> tuple[TokenBundle, uuid.UUID | None, int]:
        """读取供应商凭据及其版本信息。Args: provider_id。"""
        async with self._sessions() as session:
            row = await crud.credential.by_provider(session, provider_id)
            if row is None:
                raise LlmCredentialNotFound(
                    "这一路订阅账号还没登录，去模型管理页登录一次"
                )
            found = TokenBundle.from_cipher_text(row.token_enc, self._cipher)
            row_id = row.id
            row_version = row.row_version
        if found is None:
            raise LlmCredentialStale(_RELOGIN_HINT)
        return found, row_id, row_version

    async def _refreshed(
        self, provider_id: uuid.UUID, stale: TokenBundle
    ) -> TokenBundle:
        """在临期时执行或等待凭据续期。Args: provider_id, stale。"""
        key = f"llm-credential-refresh:{provider_id}"
        holder = secrets.token_hex(8)
        if not await self._cache.set_if_absent(
            key, holder, ttl_s=REFRESH_LOCK_TTL_S
        ):
            return await self._waited(provider_id, stale)
        try:
            current, row_id, row_version = await self._bundle_with_version(
                provider_id
            )
            if not current.is_stale(skew_s=REFRESH_SKEW_S):
                return current
            if await self._cache.exists(_backoff_key(provider_id)):
                raise LlmCredentialStale(_RELOGIN_HINT)
            return await self._exchanged(
                provider_id, current, (row_id, row_version)
            )
        finally:
            await self._cache.delete_if_owner(key, holder)

    async def _exchanged(
        self,
        provider_id: uuid.UUID,
        stale: TokenBundle,
        expected: tuple[uuid.UUID | None, int],
    ) -> TokenBundle:
        """向上游交换新令牌并写回凭据。Args: provider_id, stale, expected。"""
        try:
            fresh = (
                await self._oauth.refresh(stale.refresh_token)
            ).preserving_identity(stale)
        except LlmLoginRejected as error:
            is_marked = await self._mark_failed(
                provider_id, str(error), expected=expected
            )
            if is_marked:
                await self._cache.set_if_absent(
                    _backoff_key(provider_id),
                    "1",
                    ttl_s=REFRESH_REJECTED_BACKOFF_S,
                )
            raise LlmCredentialStale(_RELOGIN_HINT) from error
        saved, did_update = await self._save_refreshed(
            provider_id, fresh, expected
        )
        if did_update:
            _logger.info(
                "llm_credential_refreshed",
                "模型账号凭据已续期",
                provider_id=str(provider_id),
            )
        return saved

    async def _save_refreshed(
        self,
        provider_id: uuid.UUID,
        bundle: TokenBundle,
        expected: tuple[uuid.UUID | None, int],
    ) -> tuple[TokenBundle, bool]:
        """按原版本条件保存续期后的凭据。

        Args: provider_id, bundle, expected。
        """
        expected_id, expected_version = expected
        async with self._sessions() as session:
            row = await crud.credential.by_provider_for_update(
                session, provider_id
            )
            if row is None:
                raise LlmCredentialNotFound(
                    "这一路订阅账号还没登录，去模型管理页登录一次"
                )
            if row.id != expected_id or row.row_version != expected_version:
                newer = TokenBundle.from_cipher_text(
                    row.token_enc, self._cipher
                )
                if newer is None:
                    raise LlmCredentialStale(_RELOGIN_HINT)
                return newer, False
            _apply(
                row,
                bundle,
                cipher=self._cipher,
                auth_mode=row.auth_mode or AUTH_MODE_CHATGPT,
                actor=None,
            )
            return bundle, True

    async def _waited(
        self, provider_id: uuid.UUID, stale: TokenBundle
    ) -> TokenBundle:
        """等待其他续期流程完成后重新读取凭据。Args: provider_id, stale。"""
        await asyncio.sleep(REFRESH_WAIT_S)
        async with self._sessions() as session:
            row = await crud.credential.by_provider(session, provider_id)
            if row is None:
                raise LlmCredentialNotFound(
                    "这一路订阅账号还没登录，去模型管理页登录一次"
                )
            fresh = TokenBundle.from_cipher_text(row.token_enc, self._cipher)
        if fresh is not None and not fresh.is_stale(skew_s=0):
            return fresh
        return stale

    async def _mark_failed(
        self,
        provider_id: uuid.UUID,
        reason: str,
        *,
        expected: tuple[uuid.UUID | None, int],
    ) -> bool:
        """在版本匹配时记录续期失败原因。

        Args: provider_id, reason, expected。
        """
        expected_id, expected_version = expected
        async with self._sessions() as session:
            row = await crud.credential.by_provider_for_update(
                session, provider_id
            )
            if (
                row is None
                or row.id != expected_id
                or row.row_version != expected_version
            ):
                return False
            row.last_error = reason
            row.row_version = _next_version(row.row_version)
            return True


def _backoff_key(provider_id: uuid.UUID) -> str:
    """生成凭据续期退避键名。Args: provider_id。"""
    return f"llm-credential-refresh-rejected:{provider_id}"


def _apply(
    row: LlmProviderCredential,
    bundle: TokenBundle,
    *,
    cipher: SecretCipher,
    auth_mode: str,
    actor: str | None,
) -> None:
    """将令牌包字段写入凭据记录。

    Args: row, bundle, cipher, auth_mode, actor。
    """
    row.auth_mode = auth_mode
    row.token_enc = bundle.to_cipher_text(cipher)
    row.account_label = masked(bundle.account_id)
    row.plan_label = bundle.plan_type
    row.expires_at = bundle.expires_at
    row.last_refresh_at = dt.datetime.now(dt.UTC)
    row.last_error = None
    if actor is not None:
        row.updated_by = actor
    row.row_version = _next_version(row.row_version)


def _next_version(current: int | None) -> int:
    """计算下一个凭据行版本号。Args: current。"""
    return (current or 0) + 1


def masked(account_id: str | None) -> str | None:
    """对账号标识做尾部保留脱敏处理。Args: account_id。"""
    if account_id is None or account_id == "":
        return None
    if len(account_id) <= ACCOUNT_TAIL_CHARS:
        return account_id
    return f"…{account_id[-ACCOUNT_TAIL_CHARS:]}"

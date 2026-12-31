"""驱动设备码登录流程的发起与状态轮询服务。"""

import secrets
import uuid
from dataclasses import dataclass
from typing import Any, Protocol, cast

from ai_server.apps.llm_providers.enums import AUTH_MODE_CHATGPT
from ai_server.apps.llm_providers.errors import LlmLoginSessionExpired
from ai_server.apps.llm_providers.services.oauth_client import OAuthClient
from ai_server.apps.llm_providers.services.tokens import TokenBundle
from lib.cache import CacheLike
from lib.logging import get_logger

_logger = get_logger("platform.llm_providers.login")

_KEY_PREFIX = "platform:llm-device-login"  # 登录会话状态键前缀
_REF_BYTES = 24  # 登录会话句柄随机字节数
_POLL_LOCK_TTL_S = 30  # 单次轮询互斥锁存活时间（秒）


class CredentialSink(Protocol):
    """设备码登录成功后保存凭据的接收端协议。"""

    async def save(
        self,
        provider_id: uuid.UUID,
        bundle: TokenBundle,
        *,
        auth_mode: str,
        actor: str | None,
    ) -> None:
        """保存供应商登录凭据。Args: provider_id, bundle, auth_mode, actor。"""
        ...


@dataclass(frozen=True)
class LoginStarted:
    """设备码登录发起结果。"""

    ref: str
    user_code: str
    verification_uri: str
    interval_s: int
    expires_in_s: int


@dataclass(frozen=True)
class LoginProgress:
    """设备码登录轮询进度。"""

    is_done: bool
    interval_s: int


@dataclass(frozen=True)
class _Pending:
    """暂存中的设备码登录会话信息。"""

    provider_id: uuid.UUID
    device_auth_id: str
    user_code: str
    interval_s: int


class DeviceLogin:
    """协调设备码登录的发起、轮询与凭据保存。"""

    def __init__(
        self,
        *,
        oauth: OAuthClient,
        cache: CacheLike,
        store: CredentialSink,
    ) -> None:
        """初始化设备码登录服务。Args: oauth, cache, store。"""
        self._oauth = oauth
        self._cache = cache
        self._store = store

    async def start(self, provider_id: uuid.UUID) -> LoginStarted:
        """发起设备码登录并返回用户校验信息。Args: provider_id。"""
        started = await self._oauth.start_device_code()
        ref = secrets.token_urlsafe(_REF_BYTES)
        await self._cache.set_json(
            _key(ref),
            _pending_json(
                provider_id,
                device_auth_id=started.device_auth_id,
                user_code=started.user_code,
                interval_s=started.interval_s,
            ),
            ttl_s=max(started.expires_in_s, 1),
        )
        _logger.info(
            "llm_device_login_started",
            "设备码登录已开始",
            provider_id=str(provider_id),
        )
        return LoginStarted(
            ref=ref,
            user_code=started.user_code,
            verification_uri=started.verification_uri,
            interval_s=started.interval_s,
            expires_in_s=started.expires_in_s,
        )

    async def poll(
        self, ref: str, *, provider_id: uuid.UUID, actor: str | None
    ) -> LoginProgress:
        """轮询设备码登录状态并在完成后保存凭据。

        Args: ref, provider_id, actor。
        """
        pending = _read_pending(await self._cache.get_json(_key(ref)))
        if pending is None or pending.provider_id != provider_id:
            raise LlmLoginSessionExpired("这次登录已经过期，请重新开始")
        lock_key = _poll_lock_key(ref)
        holder = secrets.token_hex(8)
        if not await self._cache.set_if_absent(
            lock_key, holder, ttl_s=_POLL_LOCK_TTL_S
        ):
            return LoginProgress(is_done=False, interval_s=pending.interval_s)
        try:
            current = _read_pending(await self._cache.get_json(_key(ref)))
            if current is None or current.provider_id != provider_id:
                raise LlmLoginSessionExpired("这次登录已经过期，请重新开始")
            return await self._poll_once(ref, current, actor=actor)
        finally:
            await self._cache.delete_if_owner(lock_key, holder)

    async def _poll_once(
        self, ref: str, pending: _Pending, *, actor: str | None
    ) -> LoginProgress:
        """执行单次上游轮询与凭据交换保存。Args: ref, pending, actor。"""
        polled = await self._oauth.poll_device_code(
            device_auth_id=pending.device_auth_id,
            user_code=pending.user_code,
            interval_s=pending.interval_s,
        )
        if polled.grant is None:
            return LoginProgress(is_done=False, interval_s=polled.interval_s)
        bundle = await self._oauth.exchange_code(polled.grant)
        await self._store.save(
            pending.provider_id,
            bundle,
            auth_mode=AUTH_MODE_CHATGPT,
            actor=actor,
        )
        await self._cache.delete(_key(ref))
        _logger.info(
            "llm_device_login_done",
            "模型账号登录成功",
            provider_id=str(pending.provider_id),
        )
        return LoginProgress(is_done=True, interval_s=polled.interval_s)


def _key(ref: str) -> str:
    """生成登录会话状态键名。Args: ref。"""
    return f"{_KEY_PREFIX}:{ref}"


def _poll_lock_key(ref: str) -> str:
    """生成登录轮询互斥锁键名。Args: ref。"""
    return f"{_KEY_PREFIX}:poll:{ref}"


def _pending_json(
    provider_id: uuid.UUID,
    *,
    device_auth_id: str,
    user_code: str,
    interval_s: int,
) -> dict[str, Any]:
    """将待完成登录会话序列化为字典。

    Args: provider_id, device_auth_id, user_code, interval_s。
    """
    return {
        "provider_id": str(provider_id),
        "device_auth_id": device_auth_id,
        "user_code": user_code,
        "interval_s": interval_s,
    }


def _read_pending(given: Any) -> _Pending | None:
    """反序列化待完成登录会话信息。Args: given。"""
    if not isinstance(given, dict):
        return None
    body = cast("dict[str, Any]", given)
    provider_id = _uuid_or_none(body.get("provider_id"))
    device_auth_id = body.get("device_auth_id")
    user_code = body.get("user_code")
    if not (
        provider_id is not None
        and isinstance(device_auth_id, str)
        and isinstance(user_code, str)
    ):
        return None
    interval = body.get("interval_s")
    return _Pending(
        provider_id=provider_id,
        device_auth_id=device_auth_id,
        user_code=user_code,
        interval_s=interval if isinstance(interval, int) else 5,
    )


def _uuid_or_none(given: object) -> uuid.UUID | None:
    """将字符串解析为 UUID，非法时返回 None。Args: given。"""
    if not isinstance(given, str):
        return None
    try:
        return uuid.UUID(given)
    except ValueError:
        return None

"""提供入站身份头提取与过期前续签能力。"""

import asyncio
from collections.abc import Mapping

from ai_assistant.upstream.auth import AuthClient
from lib.auth.edge_headers import (
    HEADER_EXPIRES,
    HEADER_USER_ID,
    IDENTITY_HEADERS,
)
from lib.utils.timeutils import utcnow

FORWARDED = IDENTITY_HEADERS  # 需原样透传的身份头列表


def caller_headers(given: Mapping[str, str]) -> dict[str, str]:
    """从入站请求头中提取非空的可透传身份头。

    Args: given。
    """
    return {
        name: given[name]
        for name in FORWARDED
        if given.get(name) not in (None, "")
    }


RENEW_WHEN_LEFT_S = 15  # 提前续签阈值（秒）


class DelegatedIdentity:
    """管理用户委托身份头，在临近过期时按用户自动续签。"""

    def __init__(
        self, auth: AuthClient, *, renew_when_left_s: int = RENEW_WHEN_LEFT_S
    ) -> None:
        """初始化委托身份管理器及提前续签阈值。

        Args: auth, renew_when_left_s。
        """
        self._auth = auth
        self._renew_when_left_s = renew_when_left_s
        self._minted: dict[str, dict[str, str]] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    async def fresh(self, headers: dict[str, str]) -> dict[str, str]:
        """返回未过期的身份头集合，无法识别用户时原样返回。

        Args: headers。
        """
        user_id = headers.get(HEADER_USER_ID)
        if not user_id or self._is_alive(headers):
            return headers
        async with self._locks.setdefault(user_id, asyncio.Lock()):
            cached = self._minted.get(user_id)
            if cached is not None and self._is_alive(cached):
                return cached
            minted = await self._auth.reissue_headers(user_id)
            self._forget_expired()
            self._minted[user_id] = minted
            return minted

    def _is_alive(self, headers: Mapping[str, str]) -> bool:
        """判断给定身份头剩余有效期是否高于续签阈值。

        Args: headers。
        """
        left = _expires_at(headers)
        if left is None:
            return False
        return left - int(utcnow().timestamp()) > self._renew_when_left_s

    def _forget_expired(self) -> None:
        """清理已过期的委托身份记录。"""
        now = int(utcnow().timestamp())
        self._minted = {
            user_id: headers
            for user_id, headers in self._minted.items()
            if (_expires_at(headers) or 0) > now
        }
        self._locks = {
            user_id: lock
            for user_id, lock in self._locks.items()
            if lock.locked() or user_id in self._minted
        }


def _expires_at(headers: Mapping[str, str]) -> int | None:
    """解析身份头中的过期时间戳，缺失或无效时返回 None。

    Args: headers。
    """
    raw = headers.get(HEADER_EXPIRES)
    if raw is None:
        return None
    try:
        return int(raw)
    except ValueError:
        return None

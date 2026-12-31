"""提供按端点、幂等键与调用者维度的首次结果缓存与去重执行能力。

已确认失败时释放占位，结果无法确认时保留占位以避免重复执行；未传幂等键时直接执行且不提供幂等保证。
"""

import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from pydantic import BaseModel

from lib.cache.protocol import CacheLike
from lib.errors import (
    AppError,
    Conflict,
    DependencyUnavailable,
    ValidationFailed,
)
from lib.logging import get_logger
from lib.utils.ids import uuid7

RESULT_TTL_S = 86_400  # 幂等结果保留时长
CLAIM_TTL_S = 300  # 处理中占位保留时长
MAX_IDEMPOTENCY_KEY_LENGTH = 256  # 幂等键最大长度
_UNCONFIRMED_MARKER = "outcome_unknown"  # 结果未知占位标记

_logger = get_logger("lib.idempotency")


def _clean_key(key: str) -> str:
    """校验并去除幂等键首尾空白。

    Args: key。
    """
    cleaned = key.strip()
    if not cleaned:
        raise ValidationFailed("Idempotency-Key 不能为空")
    if len(cleaned) > MAX_IDEMPOTENCY_KEY_LENGTH:
        raise ValidationFailed("Idempotency-Key 长度超出上限")
    if any(not character.isprintable() for character in cleaned):
        raise ValidationFailed("Idempotency-Key 包含非法字符")
    return cleaned


def normalize_idempotency_key(key: str | None) -> str | None:
    """规整可选幂等键，未传时返回 None，非法值直接拒绝。

    Args: key。
    """
    return None if key is None else _clean_key(key)


@dataclass(frozen=True)
class IdempotencyStore:
    """提供按命名空间隔离的幂等占位与结果缓存能力。"""

    cache: CacheLike
    namespace: str
    should_reserve_full_window: bool = False
    claim_ttl_s: int = CLAIM_TTL_S

    @classmethod
    def for_database_writes(
        cls, cache: CacheLike, namespace: str
    ) -> "IdempotencyStore":
        """构造使用完整查重窗口的事务写入幂等存储。Args: cache, namespace。"""
        return cls(cache=cache, namespace=namespace, claim_ttl_s=RESULT_TTL_S)

    def __post_init__(self) -> None:
        """校验幂等占位期限配置为正数。"""
        if self.claim_ttl_s < 1:
            raise ValueError("幂等占位期限必须是正数")

    @property
    def _claim_lifetime(self) -> int:
        """返回当前策略下的占位保留时长。"""
        return (
            RESULT_TTL_S
            if self.should_reserve_full_window
            else self.claim_ttl_s
        )

    async def _lookup_normalized[ResultT: BaseModel](
        self,
        *,
        endpoint: str,
        key: str,
        caller: UUID,
        model: type[ResultT],
    ) -> ResultT | None:
        """按已规整的幂等键查询首次成功结果。

        Args: endpoint, key, caller, model。
        """
        cached: Any | None = await self.cache.get_json(
            self._result_key(endpoint, key, caller)
        )
        return None if cached is None else model.model_validate(cached)

    async def lookup_result[ResultT: BaseModel](
        self,
        *,
        endpoint: str,
        key: str,
        caller: UUID,
        model: type[ResultT],
    ) -> ResultT | None:
        """仅查询首次成功结果，不认领占位也不执行操作。

        Args: endpoint, key, caller, model。
        """
        normalized = _clean_key(key)
        return await self._lookup_normalized(
            endpoint=endpoint, key=normalized, caller=caller, model=model
        )

    async def run_once[ResultT: BaseModel](
        self,
        *,
        endpoint: str,
        key: str | None,
        caller: UUID,
        model: type[ResultT],
        action: Callable[[], Awaitable[ResultT]],
    ) -> ResultT:
        """按幂等键去重执行操作，重复请求直接返回首次成功结果。

        Args: endpoint, key, caller, model, action。
        """
        normalized = normalize_idempotency_key(key)
        if normalized is None:
            return await action()
        cached = await self._lookup_normalized(
            endpoint=endpoint, key=normalized, caller=caller, model=model
        )
        if cached is not None:
            return cached
        claim_key, owner = await self._claim(
            endpoint=endpoint, key=normalized, caller=caller
        )
        try:
            result = await action()
        except asyncio.CancelledError:
            if self._claim_lifetime >= RESULT_TTL_S:
                await self._retain_unconfirmed(claim_key, owner, endpoint)
            raise
        except Exception as error:
            if self._should_retain_failure(error):
                await self._retain_unconfirmed(claim_key, owner, endpoint)
            else:
                await self._release_claim(claim_key, owner, endpoint)
            raise
        await self._remember_success(
            self._result_key(endpoint, normalized, caller), endpoint, result
        )
        return result

    def _should_retain_failure(self, error: Exception) -> bool:
        """判定失败时是否保留占位以避免重复执行。Args: error。"""
        if isinstance(error, AppError):
            return error.is_outcome_unknown or (
                self.should_reserve_full_window
                and not error.is_execution_rejected
            )
        return self.should_reserve_full_window

    async def _remember_success(
        self, result_key: str, endpoint: str, result: BaseModel
    ) -> None:
        """保存已确认的成功响应。Args: result_key, endpoint, result。"""
        try:
            await self.cache.set_json(
                result_key,
                result.model_dump(mode="json", by_alias=True),
                ttl_s=RESULT_TTL_S,
            )
        except DependencyUnavailable as error:
            _logger.warning(
                "idempotency_result_store_failed",
                "幂等结果没存上，本次仍按成功返回",
                endpoint=endpoint,
                error=error,
            )

    async def _release_claim(
        self, claim_key: str, owner: str, endpoint: str
    ) -> None:
        """释放已确认未执行的幂等占位。

        Args: claim_key, owner, endpoint。
        """
        try:
            await self.cache.delete_if_owner(claim_key, owner)
        except DependencyUnavailable as error:
            _logger.warning(
                "idempotency_claim_release_failed",
                "未能释放失败请求的幂等占位，原始业务错误照常返回",
                endpoint=endpoint,
                error=error,
            )

    async def _retain_unconfirmed(
        self, claim_key: str, owner: str, endpoint: str
    ) -> None:
        """延长占位并标记操作结果未知。Args: claim_key, owner, endpoint。"""
        try:
            if await self.cache.renew_if_owner(
                claim_key,
                owner,
                ttl_s=RESULT_TTL_S,
                replacement=_UNCONFIRMED_MARKER,
            ):
                return
        except DependencyUnavailable:
            pass
        _logger.warning(
            "idempotency_outcome_retention_failed",
            "未能延长结果未知的幂等占位",
            endpoint=endpoint,
        )

    async def _claim(
        self, *, endpoint: str, key: str, caller: UUID
    ) -> tuple[str, str]:
        """认领幂等占位并返回占位键与持有者标识。

        Args: endpoint, key, caller。
        """
        claim_key = self._claim_key(endpoint, key, caller)
        owner = str(uuid7())
        ttl_s = self._claim_lifetime
        if await self.cache.set_if_absent(claim_key, owner, ttl_s=ttl_s):
            return claim_key, owner
        if await self.cache.get(claim_key) == _UNCONFIRMED_MARKER:
            raise Conflict("同一幂等键的上次操作结果未确认，请先核对操作结果")
        if self._claim_lifetime >= RESULT_TTL_S:
            raise Conflict("同一幂等键的操作仍在处理或结果未确认，请先核对")
        raise Conflict("相同幂等键的请求正在处理中，请稍后重试")

    def _result_key(self, endpoint: str, key: str, caller: UUID) -> str:
        """生成首次成功结果的缓存键。

        Args: endpoint, key, caller。
        """
        return f"{self.namespace}:idem:result:{_digest(endpoint, key, caller)}"

    def _claim_key(self, endpoint: str, key: str, caller: UUID) -> str:
        """生成幂等占位的缓存键。

        Args: endpoint, key, caller。
        """
        return f"{self.namespace}:idem:claim:{_digest(endpoint, key, caller)}"


def _digest(endpoint: str, key: str, caller: UUID) -> str:
    """将端点、幂等键与调用者标识编码为定长摘要。

    Args: endpoint, key, caller。
    """
    raw = json.dumps([endpoint, key, str(caller)], separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()

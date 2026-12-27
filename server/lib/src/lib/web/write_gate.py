"""提供写请求的幂等执行门控、请求头幂等键依赖与收据提交顺序保障。"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field, replace
from functools import partial
from typing import Annotated

from fastapi import Header
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.db import commit_before_receipt
from lib.idempotency import (
    RESULT_TTL_S,
    IdempotencyStore,
    normalize_idempotency_key,
)


def get_idempotency_key(
    idempotency_key: Annotated[str | None, Header()] = None,
) -> str | None:
    """读取并校验请求头中的幂等键。

    Args: idempotency_key。
    """
    return normalize_idempotency_key(idempotency_key)


@dataclass(frozen=True)
class WriteGate:
    """封装写请求所需的调用者身份、幂等键与数据库会话。"""

    idempotency: IdempotencyStore
    idempotency_key: str | None
    caller: CallerContext
    receipt_session: AsyncSession | None = field(default=None, kw_only=True)

    async def run_once[ResultT: BaseModel](
        self,
        *,
        endpoint: str,
        model: type[ResultT],
        action: Callable[[], Awaitable[ResultT]],
    ) -> ResultT:
        """按幂等键保证写操作仅执行一次并支持重放结果。

        Args: endpoint, model, action。
        """
        store = self.idempotency
        session = self.receipt_session
        if session is not None and self.idempotency_key is not None:
            if store.claim_ttl_s != RESULT_TTL_S:
                store = replace(store, claim_ttl_s=RESULT_TTL_S)
            action = partial(_run_before_receipt, session, action)
        return await store.run_once(
            endpoint=endpoint,
            key=self.idempotency_key,
            caller=self.caller.user_id,
            model=model,
            action=action,
        )


async def _run_before_receipt[ResultT: BaseModel](
    session: AsyncSession, action: Callable[[], Awaitable[ResultT]]
) -> ResultT:
    """执行写操作并在释放可重放结果前确认事务提交。

    Args: session, action。
    """
    result = await action()
    if session.in_transaction():
        await commit_before_receipt(session)
    return result

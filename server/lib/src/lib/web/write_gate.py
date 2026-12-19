"""请求幂等与数据库提交次序。"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field, replace
from functools import partial

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.db import commit_before_receipt
from lib.idempotency import (
    RESULT_TTL_S,
    IdempotencyStore,
    normalize_idempotency_key,
)


@dataclass(frozen=True)
class WriteGate:
    """一次写请求都要的两件事：谁在写、这次写幂等吗。

    ⚠ 打成一包不是为了好看：路由函数的形参上限是 5，而写端点天然还要带上
    自己那一两件依赖。功能模块的写上下文继承它并补自己的字段。
    """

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
        """带幂等键就只执行一次。

        Args: endpoint, model, action。
        """
        store = self.idempotency
        session = self.receipt_session
        key = normalize_idempotency_key(self.idempotency_key)
        if session is not None and key is not None:
            store = replace(store, claim_ttl_s=RESULT_TTL_S)
            action = partial(_run_before_receipt, session, action)
        return await store.run_once(
            endpoint=endpoint,
            key=key,
            caller=self.caller.user_id,
            model=model,
            action=action,
        )


async def _run_before_receipt[ResultT: BaseModel](
    session: AsyncSession, action: Callable[[], Awaitable[ResultT]]
) -> ResultT:
    """确认落库后才释放可重放结果。Args: session, action。"""
    result = await action()
    if session.in_transaction():
        await commit_before_receipt(session)
    return result

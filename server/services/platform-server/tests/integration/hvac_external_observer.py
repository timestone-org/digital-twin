"""提供外部读请求发起时数据库事务占用情况的观测工具。"""

from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from typing import Any

import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session, SessionTransaction


@contextmanager
def observe_read(
    patch: pytest.MonkeyPatch,
    target: object,
    method: str,
    before: Callable[[], Awaitable[None]] | None = None,
) -> Iterator[list[int]]:
    """在外部读请求开始时记录当前活跃事务数量。

    Args: patch, target, method, before。
    """
    owned: set[Session] = set()
    counts: list[int] = []
    original = getattr(target, method)

    def opened(
        session: Session, _transaction: SessionTransaction, _connection: object
    ) -> None:
        """记录新开启的会话。Args: session, _transaction, _connection。"""
        owned.add(session)

    def ended(session: Session, transaction: SessionTransaction) -> None:
        """移除已结束的顶层会话。Args: session, transaction。"""
        if transaction.parent is None:
            owned.discard(session)

    async def read(*args: object, **kwargs: object) -> Any:
        """拦截读取调用并记录当前活跃会话数。Args: args, kwargs。"""
        counts.append(len(owned))
        if before is not None:
            await before()
        return await original(*args, **kwargs)

    event.listen(Session, "after_begin", opened)
    event.listen(Session, "after_transaction_end", ended)
    try:
        with patch.context() as hook:
            hook.setattr(target, method, read)
            yield counts
    finally:
        event.remove(Session, "after_begin", opened)
        event.remove(Session, "after_transaction_end", ended)

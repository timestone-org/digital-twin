"""测试回滚事务上的会话工厂与短事务包装器。"""

import contextlib
from collections.abc import AsyncIterator
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncSession,
    async_sessionmaker,
)

from lib.db import run_after_commit_hooks


def rollback_sessions(
    connection: AsyncConnection,
) -> async_sessionmaker[AsyncSession]:
    """创建绑定到指定连接并自动回滚的会话工厂。

    Args: connection。
    """
    return async_sessionmaker(
        bind=connection,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )


@dataclass(frozen=True)
class MakerSessions:
    """将测试会话工厂包装为可开启短事务的上下文接口。"""

    maker: async_sessionmaker[AsyncSession]

    @contextlib.asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """开一个落在保存点上的短事务。"""
        async with self.maker() as opened:
            try:
                yield opened
            except Exception:
                await opened.rollback()
                raise
            else:
                await opened.commit()
                await run_after_commit_hooks(opened)

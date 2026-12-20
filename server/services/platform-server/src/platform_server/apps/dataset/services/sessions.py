"""提供创建或借用异步数据库会话的最小协议抽象。"""

from collections.abc import AsyncGenerator
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession


class Sessions(Protocol):
    """提供异步数据库会话上下文的协议。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        """返回一个异步数据库会话上下文管理器。"""
        ...


@dataclass(frozen=True)
class BorrowedSessions:
    """复用调用方已有会话的协议实现。"""

    opened: AsyncSession

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """产出调用方传入的异步数据库会话。"""
        yield self.opened

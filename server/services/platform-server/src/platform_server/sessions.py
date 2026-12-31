"""提供异步数据库会话上下文的共享协议。"""

from contextlib import AbstractAsyncContextManager
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

__all__ = ["Sessions"]


class Sessions(Protocol):
    """提供异步数据库会话上下文的最小协议接口。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        """返回一个异步数据库会话上下文管理器。"""
        ...

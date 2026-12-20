"""声明获取异步数据库会话上下文的最小协议接口。"""

from contextlib import AbstractAsyncContextManager
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession


class Sessions(Protocol):
    """提供短事务异步会话上下文的协议接口。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        """返回一个异步数据库会话上下文管理器。"""
        ...

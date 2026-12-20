"""可开启短数据库事务的基础端口。"""

from contextlib import AbstractAsyncContextManager
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession


class Sessions(Protocol):
    """提供开启数据库短事务会话的最小接口。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        """返回一个异步数据库事务会话上下文管理器。"""
        ...

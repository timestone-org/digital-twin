"""提供创建或借用异步数据库会话的最小协议抽象。"""

from collections.abc import AsyncGenerator
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import paired_sessions_of, register_paired_session
from platform_server.apps.dataset.crud.session_route import (
    TIMESERIES_SESSION_KEY,
)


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


async def release_read_session(session: AsyncSession) -> None:
    """结束只读查询事务并归还连接，防止外部 IO 期间长占数据库事务。

    Args: session。
    """
    await session.rollback()
    for secondary in paired_sessions_of(session):
        await secondary.rollback()


@dataclass(frozen=True)
class ReadReleasedSessions:
    """复用调用方会话执行只读准备并在退出时立即释放事务。"""

    opened: AsyncSession

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """产出已有会话并在退出上下文时回滚只读事务。"""
        try:
            yield self.opened
        finally:
            await release_read_session(self.opened)


@dataclass(frozen=True)
class PairedSessions:
    """在关系库与独立时序库分库部署时配对管理事务会话。"""

    relational: Sessions
    timeseries: Sessions

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """打开关系库会话并在分库时绑定同步提交的时序库会话。"""
        if self.timeseries is self.relational:
            async with self.relational.session() as session:
                yield session
            return
        async with (
            self.timeseries.session() as timeseries_session,
            self.relational.session() as session,
        ):
            session.info[TIMESERIES_SESSION_KEY] = timeseries_session
            register_paired_session(session, timeseries_session)
            yield session


def relational_sessions_of(sessions: Sessions) -> Sessions:
    """解析仅访问关系库元数据所需的会话工厂，避免空占时序库连接。

    Args: sessions。
    """
    if isinstance(sessions, PairedSessions):
        return sessions.relational
    return sessions


def timeseries_sessions_of(sessions: Sessions) -> Sessions:
    """解析仅访问时序记录表所需的会话工厂，避免维护期间空占关系库连接。

    Args: sessions。
    """
    if isinstance(sessions, PairedSessions):
        return sessions.timeseries
    return sessions

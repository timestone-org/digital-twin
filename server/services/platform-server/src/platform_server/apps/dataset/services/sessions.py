"""提供创建或借用异步数据库会话的最小协议抽象。"""

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import paired_sessions_of, register_paired_session
from platform_server.apps.dataset.crud.session_route import (
    DATASET_RECORD_STORE_KEY,
    TIMESERIES_SESSION_KEY,
)
from platform_server.apps.dataset.crud.store import DatasetRecordStore
from platform_server.sessions import Sessions

__all__ = [
    "BorrowedSessions",
    "PairedSessions",
    "ReadReleasedSessions",
    "Sessions",
    "relational_sessions_of",
    "release_read_session",
    "timeseries_sessions_of",
]


class _TdengineSessionHandle:
    """面向非关系时序记录存储的轻量会话句柄，避免保留期维护占用关系库连接。"""

    def __init__(self, record_store: DatasetRecordStore) -> None:
        """绑定目标台账记录存储引擎并初始化上下文信息映射。

        Args: record_store。
        """
        self.info: dict[str, object] = {DATASET_RECORD_STORE_KEY: record_store}

    async def commit(self) -> None:
        """占位提交接口以兼容统一维护循环。"""

    async def rollback(self) -> None:
        """占位回滚接口以兼容统一维护循环。"""

    async def flush(self) -> None:
        """占位刷新接口以兼容统一会话约定。"""


@dataclass(frozen=True)
class _TdengineSessionFactory:
    """产出绑定了非关系台账记录存储引擎的轻量会话工厂。"""

    record_store: DatasetRecordStore

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """产出携带台账记录存储路由键的轻量会话句柄。"""
        yield cast("AsyncSession", _TdengineSessionHandle(self.record_store))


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
    record_store: DatasetRecordStore | None = None

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """打开关系库会话并在分库或接入非关系时序引擎时绑定对应路由键。"""
        if self.record_store is not None:
            async with self.relational.session() as session:
                session.info[DATASET_RECORD_STORE_KEY] = self.record_store
                yield session
            return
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
        if sessions.record_store is not None:
            return _TdengineSessionFactory(sessions.record_store)
        return sessions.timeseries
    return sessions

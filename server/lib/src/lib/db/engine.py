"""提供异步数据库引擎与会话管理能力。"""

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from lib.db.hooks import run_after_commit_hooks
from lib.logging.logger import get_logger

_logger = get_logger("lib.db")


@dataclass(frozen=True)
class PoolProfile:
    """定义数据库连接池容量与超时配置。

    规范见 docs/agents/runtime-resilience.md §3.1。
    """

    pool_size: int = 10
    max_overflow: int = 5
    connect_timeout_s: float = 5.0
    statement_timeout_ms: int = 2000
    lock_timeout_ms: int = 3000


DEFAULT_POOL = PoolProfile()  # 默认连接池配置


class Database:
    """管理数据库引擎、会话生命周期与连通性检查。"""

    def __init__(
        self,
        *,
        dsn: str,
        profile: PoolProfile = DEFAULT_POOL,
        search_path: str | None = None,
    ) -> None:
        """初始化数据库连接池与会话工厂。

        Args: dsn, profile, search_path。
        """
        server_settings = {
            "statement_timeout": str(profile.statement_timeout_ms),
            "lock_timeout": str(profile.lock_timeout_ms),
        }
        if search_path is not None:
            server_settings["search_path"] = search_path
        self._engine: AsyncEngine = create_async_engine(
            dsn,
            pool_size=profile.pool_size,
            max_overflow=profile.max_overflow,
            pool_pre_ping=True,
            connect_args={
                "timeout": profile.connect_timeout_s,
                "server_settings": server_settings,
            },
        )
        self._sessions = async_sessionmaker(
            self._engine, expire_on_commit=False, class_=AsyncSession
        )

    @property
    def engine(self) -> AsyncEngine:
        """返回底层异步数据库引擎实例。"""
        return self._engine

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """提供带事务边界管理的异步数据库会话上下文。"""
        async with self._sessions() as session:
            try:
                yield session
            except Exception:
                await session.rollback()
                raise
            else:
                await session.commit()
                await run_after_commit_hooks(session)

    async def ping(self) -> bool:
        """检测数据库连通性。"""
        try:
            async with self._engine.connect() as connection:
                await connection.execute(text("SELECT 1"))
        except Exception as error:
            _logger.warning("db_ping_failed", "数据库不可达", error=error)
            return False
        return True

    async def dispose(self) -> None:
        """关闭并释放数据库连接池资源。"""
        await self._engine.dispose()

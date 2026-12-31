"""提供跨关系型数据库方言的异步引擎与会话管理能力。"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Mapping
from contextlib import asynccontextmanager
from typing import Any

from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import get_history

from lib.db.dialects.protocol import (
    DEFAULT_POOL,
    PoolProfile,
    RelationalDialectAdapter,
)
from lib.db.dialects.registry import resolve_dialect
from lib.db.hooks import run_after_commit_hooks
from lib.db.mixins import TimestampMixin
from lib.logging.logger import get_logger
from lib.utils.timeutils import utcnow

_logger = get_logger("lib.db")

__all__ = ["DEFAULT_POOL", "Database", "PoolProfile"]


def _attach_session_init(
    engine: AsyncEngine, statements: tuple[str, ...]
) -> None:
    """在物理连接建立时自动执行方言会话初始化语句。

    Args: engine, statements。
    """
    if not statements:
        return

    @event.listens_for(engine.sync_engine, "connect")
    def _on_connect(dbapi_connection: Any, connection_record: Any) -> None:
        """逐条执行当前方言的会话初始化 SQL。

        Args: dbapi_connection, connection_record。
        """
        del connection_record
        cursor = dbapi_connection.cursor()
        try:
            for sql in statements:
                cursor.execute(sql)
        finally:
            cursor.close()


def _fill_timestamps(
    session: Session, flush_context: Any, instances: Any
) -> None:
    """在不支持 RETURNING 的方言写入前补齐时间戳，免去插入后回查。

    Args: session, flush_context, instances。
    """
    del flush_context, instances
    now = utcnow()
    for entity in session.new:
        if isinstance(entity, TimestampMixin):
            if getattr(entity, "created_at", None) is None:
                entity.created_at = now
            if getattr(entity, "updated_at", None) is None:
                entity.updated_at = now
    for entity in session.dirty:
        if (
            isinstance(entity, TimestampMixin)
            and session.is_modified(entity, include_collections=False)
            and not get_history(entity, "updated_at").has_changes()
        ):
            entity.updated_at = now


def _session_class_for(dialect: RelationalDialectAdapter) -> type[AsyncSession]:
    """按方言能力返回会话类，非 RETURNING 方言绑定实例级时间戳钩子。

    Args: dialect。
    """
    if dialect.capabilities.has_returning:
        return AsyncSession

    class _NonReturningSession(Session):
        """绑定至非 RETURNING 方言数据库实例的同步会话子类。"""

    class _NonReturningAsyncSession(AsyncSession):
        """绑定至非 RETURNING 方言数据库实例的异步会话子类。"""

        sync_session_class = _NonReturningSession

    event.listen(_NonReturningSession, "before_flush", _fill_timestamps)
    return _NonReturningAsyncSession


class Database:
    """管理跨方言数据库引擎、会话生命周期与连通性检查。"""

    def __init__(
        self,
        *,
        dsn: str,
        profile: PoolProfile = DEFAULT_POOL,
        search_path: str | None = None,
        dialect: str | RelationalDialectAdapter | None = None,
        schema_translate_map: Mapping[str, str] | None = None,
    ) -> None:
        """初始化数据库连接池与会话工厂。

        Args: dsn, profile, search_path, dialect, schema_translate_map。
        """
        self._dialect = resolve_dialect(dsn, dialect=dialect)
        connect_args = self._dialect.build_connect_args(
            profile, search_path=search_path
        )
        engine_kwargs: dict[str, Any] = {
            "pool_size": profile.pool_size,
            "max_overflow": profile.max_overflow,
            "pool_pre_ping": True,
            "pool_recycle": profile.pool_recycle_s,
            "connect_args": connect_args,
        }
        if schema_translate_map:
            engine_kwargs["execution_options"] = {
                "schema_translate_map": dict(schema_translate_map)
            }
        self._engine: AsyncEngine = create_async_engine(dsn, **engine_kwargs)
        _attach_session_init(
            self._engine,
            self._dialect.session_init_statements(
                profile, search_path=search_path
            ),
        )
        self._sessions = async_sessionmaker(
            self._engine,
            expire_on_commit=False,
            class_=_session_class_for(self._dialect),
        )

    @property
    def engine(self) -> AsyncEngine:
        """返回底层异步数据库引擎实例。"""
        return self._engine

    @property
    def dialect(self) -> RelationalDialectAdapter:
        """返回当前连接池绑定的关系型数据库方言适配器。"""
        return self._dialect

    @property
    def dialect_name(self) -> str:
        """返回当前方言在注册表中的名称。"""
        return self._dialect.name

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

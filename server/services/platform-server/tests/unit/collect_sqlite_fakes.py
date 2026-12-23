"""提供采集点位与数据源测试使用的内存 SQLite 异步会话夹具。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import asynccontextmanager
from typing import Any

from sqlalchemy import CheckConstraint, MetaData, Table, event, text
from sqlalchemy.dialects import sqlite as sqlite_dialect
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    create_async_engine,
)
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.pool import StaticPool
from sqlalchemy.schema import DefaultClause
from sqlalchemy.sql.compiler import TypeCompiler

from platform_server.apps.collect.models import (
    CollectAuditEvent,
    CollectPoint,
    CollectPointEmbeddingState,
    CollectSource,
)
from platform_server.settings import DB_SCHEMA

_COLLECT_TABLES: tuple[Table, ...] = tuple(  # 采集点位 SQLite 内存测试表集
    CollectPoint.metadata.tables[f"{DB_SCHEMA}.{table_name}"]
    for table_name in (
        "collect_sources",
        "collect_points",
        "collect_point_embedding_states",
        "collect_audit_events",
    )
)


@compiles(JSONB, "sqlite")
def _jsonb_on_sqlite(
    _element: JSONB, _compiler: TypeCompiler, **_kwargs: Any
) -> str:
    """在 SQLite 内存库中将 JSONB 列编译为 JSON。

    Args: _element, _compiler, _kwargs。
    """
    return "JSON"


def _collect_sqlite_metadata() -> MetaData:
    """复制采集配置表结构为 SQLite 可建表形态并去除 PG 专属检查约束。"""
    metadata = MetaData()
    for table in _COLLECT_TABLES:
        copied = table.to_metadata(metadata)
        for constraint in list(copied.constraints):
            if isinstance(constraint, CheckConstraint):
                copied.constraints.remove(constraint)
        for column in copied.columns:
            default = column.server_default
            if isinstance(default, DefaultClause) and "::" in str(default.arg):
                column.server_default = DefaultClause(text("'{}'"))
    return metadata


async def sqlite_upsert_do_nothing(
    session: AsyncSession,
    target: Any,
    values: Mapping[str, Any] | Sequence[Mapping[str, Any]],
    *,
    index_elements: Sequence[Any] | None = None,
    constraint: str | None = None,
) -> int:
    """为 SQLite 内存测试提供等价的幂等忽略冲突插入。

    Args: session, target, values, index_elements, constraint。
    """
    del constraint
    table = target.__table__ if hasattr(target, "__table__") else target
    rows = [dict(values)] if isinstance(values, Mapping) else list(values)
    statement = sqlite_dialect.insert(table).values(rows)
    if index_elements is not None:
        statement = statement.on_conflict_do_nothing(
            index_elements=list(index_elements)
        )
    else:
        statement = statement.on_conflict_do_nothing()
    result = await session.execute(statement)
    return int(getattr(result, "rowcount", 0) or 0)


class CollectSqliteSessions:
    """面向采集点位测试的内存 SQLite 异步会话工厂。"""

    def __init__(self, engine: AsyncEngine) -> None:
        """绑定异步引擎实例。Args: engine。"""
        self._engine = engine

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """开启单次自动提交与异常回滚的异步会话。"""
        async with AsyncSession(self._engine, expire_on_commit=False) as db:
            try:
                yield db
                await db.commit()
            except Exception:
                await db.rollback()
                raise

    async def dispose(self) -> None:
        """释放底层内存 SQLite 引擎。"""
        await self._engine.dispose()


async def open_collect_sqlite() -> CollectSqliteSessions:
    """创建包含采集数据源、点位、嵌入状态与审计表的内存 SQLite 工厂。"""
    engine = create_async_engine(
        "sqlite+aiosqlite://",
        poolclass=StaticPool,
        execution_options={"schema_translate_map": {DB_SCHEMA: None}},
    )

    def configure_connection(connection: Any, _record: Any) -> None:
        """启用外键约束并注册 char_length 函数以兼容关系词法检索。

        Args: connection, _record。
        """
        connection.execute("PRAGMA foreign_keys=ON")
        connection.create_function(
            "char_length",
            1,
            lambda raw_text: len(raw_text) if raw_text is not None else None,
        )

    event.listen(engine.sync_engine, "connect", configure_connection)
    async with engine.begin() as connection:
        await connection.run_sync(_collect_sqlite_metadata().create_all)
    return CollectSqliteSessions(engine)


def make_collect_source(
    *,
    code: str = "plc-a",
    name: str = "一号车间 PLC",
    protocol: str = "modbus_tcp",
    description: str | None = "冷站采集源",
    is_enabled: bool = True,
) -> CollectSource:
    """构造测试用采集数据源 ORM 实例。

    Args: code, name, protocol, description, is_enabled。
    """
    return CollectSource(
        code=code,
        name=name,
        description=description,
        protocol=protocol,
        endpoint="127.0.0.1:502",
        options_json={},
        read_mode="poll",
        poll_interval_ms=1000,
        is_enabled=is_enabled,
    )


def make_collect_point(
    source_id: uuid.UUID,
    *,
    code: str,
    name: str,
    description: str | None = None,
    unit: str | None = "℃",
) -> CollectPoint:
    """构造测试用采集点位 ORM 实例。

    Args: source_id, code, name, description, unit。
    """
    return CollectPoint(
        source_id=source_id,
        code=code,
        name=name,
        description=description,
        address=f"holding:{code}:float32",
        data_type="float",
        unit=unit,
        sampling_interval_ms=1000,
        deadband=0.0,
        archive_enabled=False,
        archive_max_interval_ms=60000,
    )


__all__ = [
    "CollectAuditEvent",
    "CollectPoint",
    "CollectPointEmbeddingState",
    "CollectSource",
    "CollectSqliteSessions",
    "make_collect_point",
    "make_collect_source",
    "open_collect_sqlite",
    "sqlite_upsert_do_nothing",
]

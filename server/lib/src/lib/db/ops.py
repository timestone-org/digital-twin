"""提供跨关系型数据库方言的 DML 写操作与行锁辅助原语。"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from enum import StrEnum
from typing import Any, cast

from sqlalchemy import Select, Table, delete, update
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.dialects import postgresql as pg_dialect
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.sql import ColumnElement

from lib.db.dialects.registry import get_dialect


class RowLockMode(StrEnum):
    """表示跨方言的行级锁强弱模式。"""

    EXCLUSIVE = "exclusive"
    SHARED = "shared"
    KEY_SHARED = "key_shared"
    NO_KEY_UPDATE = "no_key_update"


def dialect_name_of(target: AsyncSession | AsyncConnection) -> str:
    """从异步会话或连接对象读取当前数据库方言名称。

    Args: target。
    """
    if isinstance(target, AsyncConnection):
        return target.dialect.name
    bind: object = getattr(target, "bind", None)
    dialect: object = getattr(bind, "dialect", None)
    name: object = getattr(dialect, "name", None)
    return name if isinstance(name, str) else "postgresql"


def _resolve_table(target: type[DeclarativeBase] | Table) -> Table:
    """将 ORM 模型类或表对象归一化为底层 Table 实例。

    Args: target。
    """
    if isinstance(target, Table):
        return target
    return cast("Table", target.__table__)


def lock_rows[RowT: tuple[Any, ...]](
    statement: Select[RowT],
    *,
    dialect_name: str,
    mode: RowLockMode = RowLockMode.EXCLUSIVE,
    is_skip_locked: bool = False,
    is_nowait: bool = False,
    of: Any = None,
) -> Select[RowT]:
    """按目标方言能力为查询附加等价行级锁子句。

    Args: statement, dialect_name, mode, is_skip_locked, is_nowait, of。
    """
    is_pg = dialect_name == "postgresql"
    read = mode in {RowLockMode.SHARED, RowLockMode.KEY_SHARED}
    key_share = is_pg and mode in {
        RowLockMode.KEY_SHARED,
        RowLockMode.NO_KEY_UPDATE,
    }
    return statement.with_for_update(
        read=read,
        key_share=key_share,
        skip_locked=is_skip_locked,
        nowait=is_nowait,
        of=of,
    )


async def upsert_do_nothing(
    session: AsyncSession,
    target: type[DeclarativeBase] | Table,
    values: Mapping[str, Any] | Sequence[Mapping[str, Any]],
    *,
    index_elements: Sequence[Any] | None = None,
    constraint: str | None = None,
) -> int:
    """执行幂等忽略冲突插入并返回实际写入行数。

    Args: session, target, values, index_elements, constraint。
    """
    table = _resolve_table(target)
    dialect_name = dialect_name_of(session)
    rows = [dict(values)] if isinstance(values, Mapping) else list(values)
    if not rows:
        return 0
    if dialect_name == "postgresql":
        statement = pg_dialect.insert(table).values(rows)
        if constraint is not None:
            statement = statement.on_conflict_do_nothing(constraint=constraint)
        elif index_elements is not None:
            statement = statement.on_conflict_do_nothing(
                index_elements=list(index_elements)
            )
        else:
            statement = statement.on_conflict_do_nothing()
        result = cast("CursorResult[Any]", await session.execute(statement))
        return max(int(result.rowcount or 0), 0)
    if dialect_name in {"mysql", "mariadb"}:
        statement = (
            mysql_dialect.insert(table).values(rows).prefix_with("IGNORE")
        )
        result = cast("CursorResult[Any]", await session.execute(statement))
        return max(int(result.rowcount or 0), 0)
    raise ValueError(f"暂不支持该方言的幂等插入：{dialect_name}")


async def insert_if_absent(
    session: AsyncSession,
    target: type[DeclarativeBase] | Table,
    values: Mapping[str, Any],
    *,
    index_elements: Sequence[Any] | None = None,
    constraint: str | None = None,
) -> bool:
    """幂等插入单条记录并返回本次是否新建成功。

    Args: session, target, values, index_elements, constraint。
    """
    inserted = await upsert_do_nothing(
        session,
        target,
        values,
        index_elements=index_elements,
        constraint=constraint,
    )
    return inserted > 0


async def upsert_do_update(
    session: AsyncSession,
    target: type[DeclarativeBase] | Table,
    values: Mapping[str, Any],
    *,
    index_elements: Sequence[Any],
    set_: Mapping[str, Any],
) -> None:
    """执行跨方言单行插入或冲突更新。

    Args: session, target, values, index_elements, set_。
    """
    table = _resolve_table(target)
    dialect_name = dialect_name_of(session)
    payload = dict(values)
    updates = dict(set_)
    if dialect_name == "postgresql":
        statement = (
            pg_dialect.insert(table)
            .values(**payload)
            .on_conflict_do_update(
                index_elements=list(index_elements), set_=updates
            )
        )
        await session.execute(statement)
        return
    if dialect_name in {"mysql", "mariadb"}:
        statement = (
            mysql_dialect.insert(table)
            .values(**payload)
            .on_duplicate_key_update(**updates)
        )
        await session.execute(statement)
        return
    raise ValueError(f"暂不支持该方言的冲突更新：{dialect_name}")


async def update_matching(
    session: AsyncSession,
    target: type[DeclarativeBase] | Table,
    conditions: Sequence[ColumnElement[bool]],
    values: Mapping[str, Any],
) -> int:
    """按条件更新记录并返回受影响行数。

    Args: session, target, conditions, values。
    """
    statement = (
        update(target)
        .where(*conditions)
        .values(**dict(values))
        .execution_options(synchronize_session=False)
    )
    result = cast("CursorResult[Any]", await session.execute(statement))
    return max(int(result.rowcount or 0), 0)


async def delete_matching(
    session: AsyncSession,
    target: type[DeclarativeBase] | Table,
    conditions: Sequence[ColumnElement[bool]],
) -> int:
    """按条件删除记录并返回已删除行数。

    Args: session, target, conditions。
    """
    statement = (
        delete(target)
        .where(*conditions)
        .execution_options(synchronize_session=False)
    )
    result = cast("CursorResult[Any]", await session.execute(statement))
    return max(int(result.rowcount or 0), 0)


def clock_now_expr(
    target: AsyncSession | AsyncConnection | str,
) -> ColumnElement[datetime]:
    """返回指定会话或方言对应的实时墙钟 SQL 表达式。

    Args: target。
    """
    name = target if isinstance(target, str) else dialect_name_of(target)
    dialect_key = "mysql" if name in {"mysql", "mariadb"} else name
    return get_dialect(dialect_key).clock_expr()

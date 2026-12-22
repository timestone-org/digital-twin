"""提供跨关系型数据库方言的事务级互斥与共享锁原语。"""

from __future__ import annotations

import hashlib
from collections.abc import Sequence

from sqlalchemy import (
    Column,
    Integer,
    MetaData,
    Table,
    event,
    func,
    select,
    text,
)
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.engine import Connection
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from lib.db.errors import DbErrorKind, classify_db_error
from lib.db.namespace import validate_namespace_identifier

TX_LOCK_TABLE = "_tx_advisory_locks"  # 非 PG 方言事务锁表名
LOCK_BUCKET_COUNT = 4096  # 固定哈希桶总数，消除动态插入间隙锁死锁
_LOCK_BUCKET_MASK = LOCK_BUCKET_COUNT - 1  # 桶位掩码
_SEED_BATCH_SIZE = 1024  # 锁桶初始化单批写入条数


def lock_key_int64(lock_key: str) -> int:
    """将任意字符串锁键确定性哈希为有符号 64 位整数。

    Args: lock_key。
    """
    digest = hashlib.blake2b(lock_key.encode("utf-8"), digest_size=8).digest()
    return int.from_bytes(digest, "big", signed=True)


def lock_bucket_id(lock_key: str) -> int:
    """将锁键确定性映射到固定哈希桶编号。

    Args: lock_key。
    """
    return lock_key_int64(lock_key) & _LOCK_BUCKET_MASK


def _seed_lock_buckets_sync(connection: Connection, table: Table) -> None:
    """在非 PostgreSQL 连接上幂等预置全部固定事务锁桶行。

    Args: connection, table。
    """
    if connection.dialect.name not in {"mysql", "mariadb"}:
        return
    existing = connection.scalar(select(func.count()).select_from(table))
    if isinstance(existing, int) and existing >= LOCK_BUCKET_COUNT:
        return
    for start in range(0, LOCK_BUCKET_COUNT, _SEED_BATCH_SIZE):
        stop = min(start + _SEED_BATCH_SIZE, LOCK_BUCKET_COUNT)
        rows = [{"bucket_id": bucket} for bucket in range(start, stop)]
        stmt = mysql_dialect.insert(table).values(rows).prefix_with("IGNORE")
        connection.execute(stmt)


def _after_create_lock_table(
    target: Table, connection: Connection, **kwargs: object
) -> None:
    """在建表事件完成后自动填充事务锁固定哈希桶。

    Args: target, connection, kwargs。
    """
    del kwargs
    _seed_lock_buckets_sync(connection, target)


def register_tx_lock_table(metadata: MetaData) -> Table:
    """在指定元数据模式中登记事务级固定哈希桶锁表。

    Args: metadata。
    """
    existing = metadata.tables.get(
        f"{metadata.schema}.{TX_LOCK_TABLE}"
        if metadata.schema
        else TX_LOCK_TABLE
    )
    if existing is not None:
        return existing
    table = Table(
        TX_LOCK_TABLE,
        metadata,
        Column("bucket_id", Integer, primary_key=True, autoincrement=False),
    )
    event.listen(table, "after_create", _after_create_lock_table)
    return table


def _lock_table(schema: str | None) -> Table:
    """构造指向目标逻辑模式的事务锁轻量表对象。

    Args: schema。
    """
    safe_schema = (
        validate_namespace_identifier(schema) if schema is not None else None
    )
    return Table(
        TX_LOCK_TABLE,
        MetaData(schema=safe_schema),
        Column("bucket_id", Integer, primary_key=True, autoincrement=False),
    )


def ensure_tx_lock_table_sync(
    connection: Connection, *, schema: str | None = None
) -> None:
    """在同步连接上为不支持事务咨询锁的方言幂等创建并预置事务锁桶表。

    Args: connection, schema。
    """
    if connection.dialect.name == "postgresql":
        return
    table = _lock_table(schema)
    table.create(bind=connection, checkfirst=True)
    _seed_lock_buckets_sync(connection, table)


async def ensure_tx_lock_table(
    connection: AsyncConnection, *, schema: str | None = None
) -> None:
    """在不支持事务咨询锁的方言上幂等创建并预置事务锁桶表。

    Args: connection, schema。
    """
    if connection.dialect.name == "postgresql":
        return
    await connection.run_sync(
        lambda sync_conn: ensure_tx_lock_table_sync(sync_conn, schema=schema)
    )


def _session_dialect_name(session: AsyncSession) -> str:
    """读取当前异步会话绑定的数据库方言名称。

    Args: session。
    """
    bind: object = getattr(session, "bind", None)
    dialect: object = getattr(bind, "dialect", None)
    name: object = getattr(dialect, "name", None)
    return name if isinstance(name, str) else "postgresql"


async def acquire_tx_lock(
    session: AsyncSession,
    lock_key: str,
    *,
    is_shared: bool = False,
    is_try_only: bool = False,
    schema: str | None = None,
) -> bool:
    """在当前数据库事务内获取命名排他或共享锁。

    Args: session, lock_key, is_shared, is_try_only, schema。
    """
    dialect_name = _session_dialect_name(session)
    if dialect_name == "postgresql":
        return await _acquire_pg_tx_lock(
            session,
            lock_key,
            is_shared=is_shared,
            is_try_only=is_try_only,
        )
    if dialect_name in {"mysql", "mariadb"}:
        return await _acquire_mysql_tx_locks(
            session,
            (lock_key,),
            is_shared=is_shared,
            is_try_only=is_try_only,
            schema=schema,
        )
    if dialect_name == "sqlite":
        return True
    raise ValueError(f"暂不支持该方言的事务锁：{dialect_name}")


async def acquire_tx_locks(
    session: AsyncSession,
    lock_keys: Sequence[str],
    *,
    is_shared: bool = False,
    schema: str | None = None,
) -> None:
    """按确定顺序批量获取事务级命名锁以避免交叉死锁。

    Args: session, lock_keys, is_shared, schema。
    """
    unique_keys = sorted(set(lock_keys))
    if not unique_keys:
        return
    dialect_name = _session_dialect_name(session)
    if dialect_name == "postgresql":
        if len(unique_keys) == 1:
            await _acquire_pg_tx_lock(
                session, unique_keys[0], is_shared=is_shared, is_try_only=False
            )
            return
        fn_name = (
            "pg_advisory_xact_lock_shared"
            if is_shared
            else "pg_advisory_xact_lock"
        )
        await session.execute(
            text(
                f"SELECT {fn_name}(h) FROM ("  # noqa: S608  # 内部白名单锁函数名
                "SELECT DISTINCT hashtextextended(k, 0) AS h "
                "FROM unnest(CAST(:keys AS text[])) AS k ORDER BY 1"
                ") AS ordered"
            ),
            {"keys": unique_keys},
        )
        return
    if dialect_name in {"mysql", "mariadb"}:
        await _acquire_mysql_tx_locks(
            session,
            unique_keys,
            is_shared=is_shared,
            is_try_only=False,
            schema=schema,
        )
        return
    for key in unique_keys:
        await acquire_tx_lock(session, key, is_shared=is_shared, schema=schema)


async def _acquire_pg_tx_lock(
    session: AsyncSession,
    lock_key: str,
    *,
    is_shared: bool,
    is_try_only: bool,
) -> bool:
    """通过 PostgreSQL 事务咨询锁函数加锁。

    Args: session, lock_key, is_shared, is_try_only。
    """
    hashed_key = func.hashtextextended(lock_key, 0)
    if is_try_only:
        fn = (
            func.pg_try_advisory_xact_lock_shared
            if is_shared
            else func.pg_try_advisory_xact_lock
        )
        return (await session.scalar(select(fn(hashed_key)))) is True
    fn = (
        func.pg_advisory_xact_lock_shared
        if is_shared
        else func.pg_advisory_xact_lock
    )
    await session.execute(select(fn(hashed_key)))
    return True


async def _acquire_mysql_tx_locks(
    session: AsyncSession,
    lock_keys: Sequence[str],
    *,
    is_shared: bool,
    is_try_only: bool,
    schema: str | None,
) -> bool:
    """通过预置固定哈希桶行锁单次有序锁定一个或多个键，消除间隙锁死锁。

    Args: session, lock_keys, is_shared, is_try_only, schema。
    """
    table = _lock_table(schema)
    buckets = sorted({lock_bucket_id(key) for key in lock_keys})
    select_stmt = (
        select(table.c.bucket_id)
        .where(table.c.bucket_id.in_(buckets))
        .order_by(table.c.bucket_id.asc())
        .with_for_update(read=is_shared, nowait=is_try_only)
    )
    try:
        result = await session.scalars(select_stmt)
        found = list(result.all())
        if len(found) == len(buckets):
            return True
    except DBAPIError as error:
        classified = classify_db_error(error, dialect_name="mysql")
        if is_try_only and classified.kind == DbErrorKind.LOCK_TIMEOUT:
            return False
        raise
    raise RuntimeError(
        f"事务锁表 {TX_LOCK_TABLE} 未完成桶行预置"
        f"（期望 {len(buckets)}，实际 {len(found)}）"
    )

"""提供过期台账记录清理与存储维护的数据访问能力。"""

import re
import uuid
from datetime import datetime, timedelta
from typing import Any, cast

from sqlalchemy import CursorResult, DateTime, bindparam, select, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.crud.session_route import (
    record_session_of,
    record_store_of,
)
from platform_server.apps.dataset.models import DatasetRecord
from platform_server.settings import DB_SCHEMA

RECORDS_TABLE = f"{DB_SCHEMA}.{DatasetRecord.__tablename__}"  # 记录表全限定名

TIMESCALE_SCHEMA = "public"  # 时序扩展所在模式名

REINDEX_LOCK_TIMEOUT = "5s"  # 索引重建等锁超时

CHUNK_OVERLAP_MARGIN = timedelta(days=7, seconds=1)  # 分块筛选时间余量

CHUNK_NAME = re.compile(r'^[A-Za-z0-9_."$]+$')  # 分块名称安全白名单

# 按时间窗删除记录语句
DELETE_SQL = text(f"""
    DELETE FROM {RECORDS_TABLE}
     WHERE table_id = :table_id
       AND ts >= :from_ts
       AND ts < :to_ts
    """).bindparams(  # noqa: S608 —— 表名是本模块的常量，谓词里全是绑定参数
    bindparam("table_id", type_=UUID(as_uuid=True)),
    bindparam("from_ts", type_=DateTime(timezone=True)),
    bindparam("to_ts", type_=DateTime(timezone=True)),
)

# 查询时间窗关联分块语句
CHUNKS_SQL = text(f"""
    SELECT {TIMESCALE_SCHEMA}.show_chunks(
             '{RECORDS_TABLE}',
             older_than => :older_than,
             newer_than => :newer_than
           )::text AS chunk_name
    """).bindparams(
    bindparam("older_than", type_=DateTime(timezone=True)),
    bindparam("newer_than", type_=DateTime(timezone=True)),
)


async def delete_window(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    from_ts: datetime,
    to_ts: datetime,
) -> int:
    """删除指定台账在左闭右开时间窗内的记录并返回删除条数。

    Args: session, table_id, from_ts, to_ts。
    """
    store = record_store_of(session)
    if store is not None:
        return await store.delete_window(
            table_id=table_id, from_ts=from_ts, to_ts=to_ts
        )
    session = record_session_of(session)
    result = await session.execute(
        DELETE_SQL.bindparams(table_id=table_id, from_ts=from_ts, to_ts=to_ts)
    )
    return max(0, cast("CursorResult[Any]", result).rowcount)


async def oldest_ts(
    session: AsyncSession, table_id: uuid.UUID
) -> datetime | None:
    """获取指定台账最早一条记录的时间戳。

    Args: session, table_id。
    """
    store = record_store_of(session)
    if store is not None:
        return await store.oldest_ts(table_id)
    session = record_session_of(session)
    rows = await session.execute(
        select(DatasetRecord.ts)
        .where(DatasetRecord.table_id == table_id)
        .order_by(DatasetRecord.ts.asc())
        .limit(1)
    )
    return rows.scalars().first()


def _shift_bound(moment: datetime, delta: timedelta) -> datetime:
    """按偏移量扩展时间边界，越界时保持原值。

    Args: moment, delta。
    """
    try:
        return moment + delta
    except OverflowError:
        return moment


async def chunks_in_span(
    session: AsyncSession, *, since: datetime, until: datetime
) -> list[str]:
    """获取与指定时间窗相交的分块名称列表。

    Args: session, since, until。
    """
    store = record_store_of(session)
    if store is not None:
        return await store.chunks_in_span(since=since, until=until)
    session = record_session_of(session)
    padded_since = _shift_bound(since, -CHUNK_OVERLAP_MARGIN)
    padded_until = _shift_bound(until, CHUNK_OVERLAP_MARGIN)
    rows = await session.execute(
        CHUNKS_SQL.bindparams(older_than=padded_until, newer_than=padded_since)
    )
    return [str(row.chunk_name) for row in rows.all() if row.chunk_name]


async def reindex_chunk(session: AsyncSession, name: str) -> None:
    """重建指定分块的索引并限制等锁时长。

    Args: session, name。
    """
    store = record_store_of(session)
    if store is not None:
        await store.reindex_chunk(name)
        return
    session = record_session_of(session)
    await session.execute(
        text(f"SET LOCAL lock_timeout = '{REINDEX_LOCK_TIMEOUT}'")
    )
    await session.execute(text(f"REINDEX TABLE {name}"))

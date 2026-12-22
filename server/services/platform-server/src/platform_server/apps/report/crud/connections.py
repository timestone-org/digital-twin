"""报告第三方 HTTP/HTTPS 连接持久化查询。"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.report.models.entities import (
    ReportApiConnectionRecord,
)


async def list_all(
    session: AsyncSession, *, is_enabled_only: bool = False
) -> list[ReportApiConnectionRecord]:
    """按编码有序读取全部在线管理的连接。Args: session, is_enabled_only。"""
    stmt = select(ReportApiConnectionRecord).order_by(
        ReportApiConnectionRecord.code.asc(),
        ReportApiConnectionRecord.id.asc(),
    )
    if is_enabled_only:
        stmt = stmt.where(ReportApiConnectionRecord.is_enabled.is_(True))
    return list((await session.execute(stmt)).scalars().all())


async def get_by_id(
    session: AsyncSession,
    connection_id: uuid.UUID,
    *,
    should_lock: bool = False,
) -> ReportApiConnectionRecord | None:
    """按主键读取单条连接，可选加行级排他锁防止并发覆盖。

    Args: session, connection_id, should_lock。
    """
    if not should_lock:
        return await session.get(ReportApiConnectionRecord, connection_id)
    stmt = (
        select(ReportApiConnectionRecord)
        .where(ReportApiConnectionRecord.id == connection_id)
        .with_for_update()
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def get_by_code(
    session: AsyncSession, code: str
) -> ReportApiConnectionRecord | None:
    """按编码读取单条连接。Args: session, code。"""
    stmt = select(ReportApiConnectionRecord).where(
        ReportApiConnectionRecord.code == code
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def create(
    session: AsyncSession, record: ReportApiConnectionRecord
) -> ReportApiConnectionRecord:
    """新增在线管理连接记录。Args: session, record。"""
    session.add(record)
    await session.flush()
    return record


async def delete(
    session: AsyncSession, record: ReportApiConnectionRecord
) -> None:
    """删除连接记录。Args: session, record。"""
    await session.delete(record)
    await session.flush()

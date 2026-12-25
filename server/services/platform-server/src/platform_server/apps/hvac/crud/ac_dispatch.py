"""提供 HVAC 异步投递任务的认领、租约核验与清理能力。"""

import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import clock_now_expr, dialect_name_of, update_matching
from lib.utils.ids import uuid7
from platform_server.apps.hvac.models import AcDispatch


@dataclass(frozen=True)
class PendingDispatch:
    """表示已认领待发布的投递任务内容。"""

    id: uuid.UUID
    token: uuid.UUID
    kind: str
    fields: dict[str, str]


async def database_now(session: AsyncSession) -> datetime:
    """获取数据库当前时间。Args: session。"""
    result = await session.scalar(select(clock_now_expr(session)))
    if result is None:
        raise RuntimeError("数据库未返回当前时刻")
    return result


async def claim_dispatch(
    session: AsyncSession,
    kinds: Collection[str],
    requested: tuple[uuid.UUID, ...] | None,
    lease_s: float,
) -> PendingDispatch | None:
    """认领一条到期且尚未投递的任务。

    Args: session, kinds, requested, lease_s。
    """
    now = await database_now(session)
    pending = select(AcDispatch).where(
        AcDispatch.kind.in_(kinds),
        AcDispatch.dispatch_after <= now,
        AcDispatch.published_at.is_(None),
        AcDispatch.entry_id.is_(None),
    )
    if requested is not None:
        pending = pending.where(AcDispatch.id.in_(requested))
    row = await session.scalar(
        pending.order_by(AcDispatch.dispatch_after, AcDispatch.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if row is None:
        return None
    token = uuid7()
    row.dispatch_token = token
    row.dispatch_after = now + timedelta(seconds=lease_s)
    return PendingDispatch(row.id, token, row.kind, dict(row.fields))


async def is_current(session: AsyncSession, attempt: PendingDispatch) -> bool:
    """核验投递任务的当前租约是否仍然有效。Args: session, attempt。"""
    now_expr = clock_now_expr(session)
    result = await session.scalar(
        select(AcDispatch.id).where(
            AcDispatch.id == attempt.id,
            AcDispatch.dispatch_token == attempt.token,
            AcDispatch.dispatch_after > now_expr,
            AcDispatch.published_at.is_(None),
            AcDispatch.entry_id.is_(None),
        )
    )
    return result is not None


async def mark_published(
    session: AsyncSession, attempt: PendingDispatch
) -> None:
    """记录当前持有者已完成任务发布。Args: session, attempt。"""
    now_expr = clock_now_expr(session)
    await session.execute(
        update(AcDispatch)
        .where(
            AcDispatch.id == attempt.id,
            AcDispatch.dispatch_token == attempt.token,
            AcDispatch.dispatch_after > now_expr,
        )
        .values(published_at=now_expr, dispatch_token=None)
    )


async def lock_dispatch(
    session: AsyncSession, dispatch_id: uuid.UUID
) -> AcDispatch | None:
    """获取并锁定待消费认领的投递记录。Args: session, dispatch_id。"""
    return await session.get(
        AcDispatch,
        dispatch_id,
        with_for_update=True,
        populate_existing=True,
    )


async def complete(
    session: AsyncSession, dispatch_id: uuid.UUID, token: uuid.UUID
) -> bool:
    """确认当前消费者已完成投递任务处理。

    Args: session, dispatch_id, token。
    """
    now_expr = clock_now_expr(session)
    updated = await update_matching(
        session,
        AcDispatch,
        (
            AcDispatch.id == dispatch_id,
            AcDispatch.execution_token == token,
            AcDispatch.execution_until > now_expr,
            AcDispatch.completed_at.is_(None),
        ),
        {
            "completed_at": now_expr,
            "execution_token": None,
            "execution_until": None,
        },
    )
    return updated > 0


async def release_execution(
    session: AsyncSession, dispatch_id: uuid.UUID, token: uuid.UUID
) -> bool:
    """释放未完成投递任务的执行租约以便重新消费。

    Args: session, dispatch_id, token。
    """
    updated = await update_matching(
        session,
        AcDispatch,
        (
            AcDispatch.id == dispatch_id,
            AcDispatch.execution_token == token,
            AcDispatch.completed_at.is_(None),
        ),
        {
            "execution_token": None,
            "execution_until": None,
        },
    )
    return updated > 0


async def prune_completed(session: AsyncSession) -> None:
    """清理一天前已处理完毕的投递记录。Args: session。"""
    cutoff = await database_now(session) - timedelta(days=1)
    expired = (
        select(AcDispatch.id)
        .where(AcDispatch.completed_at < cutoff)
        .order_by(AcDispatch.completed_at, AcDispatch.id)
        .limit(200)
        .with_for_update(skip_locked=True)
    )
    if dialect_name_of(session) == "postgresql":
        await session.execute(
            delete(AcDispatch).where(AcDispatch.id.in_(expired))
        )
        return
    expired_ids = list(await session.scalars(expired))
    if expired_ids:
        await session.execute(
            delete(AcDispatch).where(AcDispatch.id.in_(expired_ids))
        )

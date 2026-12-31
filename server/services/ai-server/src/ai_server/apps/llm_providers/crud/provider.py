"""供应商记录的数据访问，只负责读写而不提交事务。"""

import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers.models import LlmProvider


async def list_page(
    session: AsyncSession, *, offset: int, limit: int
) -> tuple[list[LlmProvider], int]:
    """按名称排序分页查询供应商列表与总数。

    Args: session, offset, limit。
    """
    total = await session.scalar(select(func.count()).select_from(LlmProvider))
    rows = await session.execute(
        select(LlmProvider)
        .order_by(LlmProvider.name.asc())
        .offset(offset)
        .limit(limit)
    )
    return list(rows.scalars().all()), int(total or 0)


async def list_all(session: AsyncSession) -> list[LlmProvider]:
    """按名称排序查询全部供应商。

    Args: session。
    """
    rows = await session.execute(
        select(LlmProvider).order_by(LlmProvider.name.asc())
    )
    return list(rows.scalars().all())


async def get(
    session: AsyncSession,
    provider_id: uuid.UUID,
    *,
    should_lock: bool = False,
) -> LlmProvider | None:
    """按标识查询供应商记录，可按需加行锁。

    Args: session, provider_id, should_lock。
    """
    if not should_lock:
        return await session.get(LlmProvider, provider_id)
    rows = await session.execute(
        select(LlmProvider)
        .where(LlmProvider.id == provider_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return rows.scalars().one_or_none()


async def by_name(session: AsyncSession, name: str) -> LlmProvider | None:
    """按名称查询供应商记录。

    Args: session, name。
    """
    rows = await session.execute(
        select(LlmProvider).where(LlmProvider.name == name)
    )
    return rows.scalars().one_or_none()


def add(session: AsyncSession, row: LlmProvider) -> LlmProvider:
    """将供应商记录加入当前会话。

    Args: session, row。
    """
    session.add(row)
    return row


async def delete(session: AsyncSession, row: LlmProvider) -> None:
    """删除指定的供应商记录。

    Args: session, row。
    """
    await session.delete(row)

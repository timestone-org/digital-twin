"""用途分配行的数据访问。只做查询与写入，**不提交**。"""

import uuid

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers.models import LlmAssignment


async def list_all(session: AsyncSession) -> list[LlmAssignment]:
    """全部分配行。

    Args: session。
    """
    rows = await session.execute(
        select(LlmAssignment).order_by(LlmAssignment.purpose.asc())
    )
    return list(rows.scalars().all())


async def get(session: AsyncSession, purpose: str) -> LlmAssignment | None:
    """按用途取一行；没有给 None。

    Args: session, purpose。
    """
    return await session.get(LlmAssignment, purpose)


async def purposes_of(
    session: AsyncSession, provider_id: uuid.UUID
) -> list[str]:
    """此刻指着这一路的用途码。

    Args: session, provider_id。
    """
    rows = await session.execute(
        select(LlmAssignment.purpose)
        .where(LlmAssignment.provider_id == provider_id)
        .order_by(LlmAssignment.purpose.asc())
    )
    return list(rows.scalars().all())


async def for_provider(
    session: AsyncSession, provider_id: uuid.UUID
) -> list[LlmAssignment]:
    """此刻指着这一路的分配行。

    Args: session, provider_id。
    """
    rows = await session.execute(
        select(LlmAssignment)
        .where(LlmAssignment.provider_id == provider_id)
        .order_by(LlmAssignment.purpose.asc())
    )
    return list(rows.scalars().all())


async def count_for(session: AsyncSession, provider_id: uuid.UUID) -> int:
    """指着这一路的用途有几个。

    Args: session, provider_id。
    """
    total = await session.scalar(
        select(func.count())
        .select_from(LlmAssignment)
        .where(LlmAssignment.provider_id == provider_id)
    )
    return int(total or 0)


def add(session: AsyncSession, row: LlmAssignment) -> LlmAssignment:
    """挂进会话。**不要 commit**。

    Args: session, row。
    """
    session.add(row)
    return row


async def upsert(
    session: AsyncSession,
    *,
    purpose: str,
    provider_id: uuid.UUID,
    model_name: str,
    actor: str,
) -> LlmAssignment:
    """原子插入或更新用途分配行，避免并发 PUT 撞主键（database-standard §6）。

    Args: session, purpose, provider_id, model_name, actor。
    """
    statement = (
        pg_insert(LlmAssignment)
        .values(
            purpose=purpose,
            provider_id=provider_id,
            model_name=model_name,
            updated_by=actor,
        )
        .on_conflict_do_update(
            index_elements=[LlmAssignment.purpose],
            set_={
                "provider_id": provider_id,
                "model_name": model_name,
                "updated_by": actor,
                "updated_at": func.now(),
            },
        )
        .returning(LlmAssignment)
        .execution_options(populate_existing=True)
    )
    rows = await session.scalars(statement)
    return rows.one()


async def delete(session: AsyncSession, row: LlmAssignment) -> None:
    """删一行。

    Args: session, row。
    """
    await session.delete(row)

"""用途分配记录的数据访问，只负责读写而不提交事务。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers.models import LlmAssignment, LlmProvider
from lib.db import dialect_name_of, upsert_do_update, utc_now


async def list_all(session: AsyncSession) -> list[LlmAssignment]:
    """查询全部用途分配记录。

    Args: session。
    """
    rows = await session.execute(
        select(LlmAssignment).order_by(LlmAssignment.purpose.asc())
    )
    return list(rows.scalars().all())


async def get(session: AsyncSession, purpose: str) -> LlmAssignment | None:
    """按用途查询分配记录。

    Args: session, purpose。
    """
    return await session.get(LlmAssignment, purpose)


async def purposes_of(
    session: AsyncSession, provider_id: uuid.UUID
) -> list[str]:
    """查询引用指定供应商的全部用途码。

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
    """查询引用指定供应商的全部用途分配记录。

    Args: session, provider_id。
    """
    rows = await session.execute(
        select(LlmAssignment)
        .where(LlmAssignment.provider_id == provider_id)
        .order_by(LlmAssignment.purpose.asc())
    )
    return list(rows.scalars().all())


async def count_for(session: AsyncSession, provider_id: uuid.UUID) -> int:
    """统计引用指定供应商的用途数量。

    Args: session, provider_id。
    """
    total = await session.scalar(
        select(func.count())
        .select_from(LlmAssignment)
        .where(LlmAssignment.provider_id == provider_id)
    )
    return int(total or 0)


async def for_purposes(
    session: AsyncSession, purposes: Sequence[str]
) -> list[tuple[LlmAssignment, LlmProvider]]:
    """按用途列表联表查询分配记录及对应供应商。

    Args: session, purposes。
    """
    rows = await session.execute(
        select(LlmAssignment, LlmProvider)
        .join(LlmProvider, LlmAssignment.provider_id == LlmProvider.id)
        .where(LlmAssignment.purpose.in_(purposes))
    )
    return [(assignment, provider) for assignment, provider in rows.all()]


async def upsert(
    session: AsyncSession,
    *,
    purpose: str,
    provider_id: uuid.UUID,
    model_name: str,
    actor: str,
) -> LlmAssignment:
    """插入或更新指定用途的分配记录。

    Args: session, purpose, provider_id, model_name, actor。
    """
    if dialect_name_of(session) == "postgresql":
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
    await upsert_do_update(
        session,
        LlmAssignment,
        {
            "purpose": purpose,
            "provider_id": provider_id,
            "model_name": model_name,
            "updated_by": actor,
        },
        index_elements=[LlmAssignment.purpose],
        set_={
            "provider_id": provider_id,
            "model_name": model_name,
            "updated_by": actor,
            "updated_at": utc_now(),
        },
    )
    rows = await session.scalars(
        select(LlmAssignment)
        .where(LlmAssignment.purpose == purpose)
        .execution_options(populate_existing=True)
    )
    return rows.one()


async def delete(session: AsyncSession, row: LlmAssignment) -> None:
    """删除指定的用途分配记录。

    Args: session, row。
    """
    await session.delete(row)

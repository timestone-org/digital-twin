"""供应商登录凭据的数据访问，只负责读写而不提交事务。"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers.models import LlmProviderCredential


async def by_provider(
    session: AsyncSession, provider_id: uuid.UUID
) -> LlmProviderCredential | None:
    """查询指定供应商的登录凭据。

    Args: session, provider_id。
    """
    rows = await session.execute(
        select(LlmProviderCredential).where(
            LlmProviderCredential.provider_id == provider_id
        )
    )
    return rows.scalars().one_or_none()


async def by_provider_for_update(
    session: AsyncSession, provider_id: uuid.UUID
) -> LlmProviderCredential | None:
    """查询并锁定指定供应商的登录凭据以供续期更新。

    Args: session, provider_id。
    """
    rows = await session.execute(
        select(LlmProviderCredential)
        .where(LlmProviderCredential.provider_id == provider_id)
        .with_for_update()
    )
    return rows.scalars().one_or_none()


def add(
    session: AsyncSession, row: LlmProviderCredential
) -> LlmProviderCredential:
    """将登录凭据记录加入当前会话。

    Args: session, row。
    """
    session.add(row)
    return row

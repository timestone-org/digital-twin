"""提供内容写入前的知识库级锁获取能力。"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeDocument,
    KnowledgeSource,
)


async def base(session: AsyncSession, identity: uuid.UUID) -> None:
    """获取指定知识库的写前协调锁。Args: session, identity。"""
    await session.execute(
        select(KnowledgeBase.id)
        .where(KnowledgeBase.id == identity)
        .with_for_update(key_share=True)
    )


async def document(session: AsyncSession, identity: uuid.UUID) -> None:
    """按文档 ID 获取所属知识库的写前协调锁。Args: session, identity。"""
    await session.execute(
        select(KnowledgeBase.id)
        .join(KnowledgeDocument, KnowledgeDocument.base_id == KnowledgeBase.id)
        .where(KnowledgeDocument.id == identity)
        .with_for_update(of=KnowledgeBase, key_share=True)
    )


async def source(session: AsyncSession, identity: uuid.UUID) -> None:
    """按来源 ID 获取所属知识库的写前协调锁。Args: session, identity。"""
    await session.execute(
        select(KnowledgeBase.id)
        .join(KnowledgeSource, KnowledgeSource.base_id == KnowledgeBase.id)
        .where(KnowledgeSource.id == identity)
        .with_for_update(of=KnowledgeBase, key_share=True)
    )

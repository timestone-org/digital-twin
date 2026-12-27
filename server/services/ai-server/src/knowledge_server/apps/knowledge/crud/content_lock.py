"""提供内容写入前的知识库级锁获取与跨方言内容修订号递增能力。"""

import uuid
from collections.abc import Collection

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeDocument,
    KnowledgeSource,
)
from lib.db import RowLockMode, dialect_name_of, lock_rows


async def base(session: AsyncSession, identity: uuid.UUID) -> bool:
    """获取指定知识库的写前协调锁并返回该库是否存在。

    Args: session, identity。
    """
    statement = lock_rows(
        select(KnowledgeBase.id).where(KnowledgeBase.id == identity),
        dialect_name=dialect_name_of(session),
        mode=RowLockMode.NO_KEY_UPDATE,
    )
    return (await session.execute(statement)).scalar_one_or_none() is not None


async def document(session: AsyncSession, identity: uuid.UUID) -> None:
    """按文档 ID 获取所属知识库的写前协调锁。Args: session, identity。"""
    statement = lock_rows(
        select(KnowledgeBase.id)
        .join(KnowledgeDocument, KnowledgeDocument.base_id == KnowledgeBase.id)
        .where(KnowledgeDocument.id == identity),
        dialect_name=dialect_name_of(session),
        mode=RowLockMode.NO_KEY_UPDATE,
        of=KnowledgeBase,
    )
    await session.execute(statement)


async def source(session: AsyncSession, identity: uuid.UUID) -> None:
    """按来源 ID 获取所属知识库的写前协调锁。Args: session, identity。"""
    statement = lock_rows(
        select(KnowledgeBase.id)
        .join(KnowledgeSource, KnowledgeSource.base_id == KnowledgeBase.id)
        .where(KnowledgeSource.id == identity),
        dialect_name=dialect_name_of(session),
        mode=RowLockMode.NO_KEY_UPDATE,
        of=KnowledgeBase,
    )
    await session.execute(statement)


async def bump_content_revision(
    session: AsyncSession, base_ids: Collection[uuid.UUID]
) -> None:
    """在非触发器方言上按确定顺序递增受影响知识库的内容修订号。

    Args: session, base_ids。
    """
    if dialect_name_of(session) == "postgresql" or not base_ids:
        return
    for base_id in sorted(set(base_ids)):
        await session.execute(
            update(KnowledgeBase)
            .where(KnowledgeBase.id == base_id)
            .values(
                content_revision=func.coalesce(
                    KnowledgeBase.content_revision, 0
                )
                + 1
            )
        )


async def bump_document_revisions(
    session: AsyncSession, document_ids: Collection[uuid.UUID]
) -> None:
    """在非触发器方言上递增指定文档所属知识库的内容修订号。

    Args: session, document_ids。
    """
    if dialect_name_of(session) == "postgresql" or not document_ids:
        return
    base_ids = (
        await session.scalars(
            select(KnowledgeDocument.base_id)
            .where(KnowledgeDocument.id.in_(document_ids))
            .distinct()
        )
    ).all()
    await bump_content_revision(session, base_ids)

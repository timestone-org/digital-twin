"""提供知识来源记录的查询与写入能力，不负责事务提交。"""

import uuid
from datetime import datetime
from typing import Any, cast

from sqlalchemy import delete, select, union, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud import content_lock
from knowledge_server.apps.knowledge.crud.session_route import (
    is_split_vector,
    purge_document_vectors,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeChunk,
    KnowledgeDocument,
    KnowledgeSource,
    KnowledgeSourceRecord,
)
from lib.db import dialect_name_of


async def insert_source(
    session: AsyncSession,
    base_id: uuid.UUID,
    kind: str,
    name: str,
    config: dict[str, Any],
) -> KnowledgeSource:
    """新增一条知识来源记录并刷新以获取标识。

    Args: session, base_id, kind, name, config。
    """
    row = KnowledgeSource(
        base_id=base_id, kind=kind, name=name, config_json=config
    )
    session.add(row)
    await session.flush()
    return row


async def get_source(
    session: AsyncSession,
    source_id: uuid.UUID,
    *,
    is_locked: bool = False,
    should_include_detached: bool = False,
) -> KnowledgeSource | None:
    """按标识查询知识来源，可选锁定记录或包含已解绑来源。

    Args: session, source_id, is_locked, should_include_detached。
    """
    if is_locked:
        await content_lock.source(session, source_id)
    query = (
        select(KnowledgeSource)
        .where(KnowledgeSource.id == source_id)
        .execution_options(populate_existing=True)
    )
    if not should_include_detached:
        query = query.where(KnowledgeSource.detached_at.is_(None))
    found = await session.execute(
        query.with_for_update() if is_locked else query
    )
    return found.scalar_one_or_none()


async def list_sources(
    session: AsyncSession, base_id: uuid.UUID
) -> list[KnowledgeSource]:
    """列出指定知识库下未解绑的全部知识来源。

    Args: session, base_id。
    """
    rows = await session.execute(
        select(KnowledgeSource)
        .where(
            KnowledgeSource.base_id == base_id,
            KnowledgeSource.detached_at.is_(None),
        )
        .order_by(KnowledgeSource.created_at)
    )
    return list(rows.scalars())


async def find_source_by_kind(
    session: AsyncSession, base_id: uuid.UUID, kind: str
) -> KnowledgeSource | None:
    """按类型查找指定知识库下的首条未解绑来源。

    Args: session, base_id, kind。
    """
    found = await session.execute(
        select(KnowledgeSource)
        .where(
            KnowledgeSource.base_id == base_id,
            KnowledgeSource.detached_at.is_(None),
        )
        .where(KnowledgeSource.kind == kind)
        .order_by(KnowledgeSource.created_at)
        .limit(1)
    )
    return found.scalar_one_or_none()


async def delete_source(session: AsyncSession, source_id: uuid.UUID) -> int:
    """删除指定知识来源并返回受影响行数。

    Args: session, source_id。
    """
    await content_lock.source(session, source_id)
    cascaded_bases: list[uuid.UUID] = []
    if dialect_name_of(session) != "postgresql":
        cascaded_bases = list(
            (
                await session.scalars(
                    select(KnowledgeDocument.base_id)
                    .where(KnowledgeDocument.source_id == source_id)
                    .distinct()
                )
            ).all()
        )
    if is_split_vector(session):
        doc_ids = list(
            (
                await session.scalars(
                    select(KnowledgeDocument.id).where(
                        KnowledgeDocument.source_id == source_id
                    )
                )
            ).all()
        )
        chunk_ids = (
            list(
                (
                    await session.scalars(
                        select(KnowledgeChunk.id).where(
                            KnowledgeChunk.document_id.in_(doc_ids)
                        )
                    )
                ).all()
            )
            if doc_ids
            else []
        )
        await purge_document_vectors(session, doc_ids, chunk_ids)
    done = await session.execute(
        delete(KnowledgeSource).where(KnowledgeSource.id == source_id)
    )
    affected = max(0, cast("CursorResult[Any]", done).rowcount)
    if affected > 0 and cascaded_bases:
        await content_lock.bump_content_revision(session, cascaded_bases)
    return affected


async def mark_synced(
    session: AsyncSession,
    source_id: uuid.UUID,
    cursor: str | None,
    when: datetime,
) -> int:
    """记录来源的同步进度并清空上次失败原因。

    Args: session, source_id, cursor, when。
    """
    done = await session.execute(
        update(KnowledgeSource)
        .where(KnowledgeSource.id == source_id)
        .values(sync_cursor=cursor, last_synced_at=when, last_error="")
    )
    return max(0, cast("CursorResult[Any]", done).rowcount)


async def mark_sync_failed(
    session: AsyncSession,
    source_id: uuid.UUID,
    reason: str,
    expected_when: datetime | None = None,
) -> int:
    """记录来源的同步失败原因而不改变同步进度。

    Args: session, source_id, reason, expected_when。
    """
    done = await session.execute(
        update(KnowledgeSource)
        .where(KnowledgeSource.id == source_id)
        .where(KnowledgeSource.last_synced_at == expected_when)
        .values(last_error=reason)
    )
    return max(0, cast("CursorResult[Any]", done).rowcount)


async def imported_sources(
    session: AsyncSession, source_ids: list[uuid.UUID]
) -> set[uuid.UUID]:
    """批量查询已登记文档或稳定记录的来源标识集合。

    Args: session, source_ids。
    """
    if not source_ids:
        return set()
    rows = await session.scalars(
        union(
            select(KnowledgeDocument.source_id).where(
                KnowledgeDocument.source_id.in_(source_ids)
            ),
            select(KnowledgeSourceRecord.source_id).where(
                KnowledgeSourceRecord.source_id.in_(source_ids)
            ),
        )
    )
    return set(rows)

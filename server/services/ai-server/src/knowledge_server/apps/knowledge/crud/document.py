"""提供知识库文档数据访问能力，不负责事务提交。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, cast

from sqlalchemy import Select, Update, delete, func, select, update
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
)
from lib.db import dialect_name_of, update_matching


@dataclass(frozen=True)
class DocumentWrite:
    """登记文档所需的写入参数。"""

    document_id: uuid.UUID
    base_id: uuid.UUID
    source_id: uuid.UUID
    external_ref: str
    title: str
    media_type: str
    object_key: str
    byte_size: int
    content_hash: str
    ingest_generation: uuid.UUID | None = None
    source_revision_state: str | None = None


async def insert_document(session: AsyncSession, write: DocumentWrite) -> None:
    """插入一条文档记录。

    Args: session, write。
    """
    await content_lock.base(session, write.base_id)
    session.add(
        KnowledgeDocument(
            id=write.document_id,
            base_id=write.base_id,
            source_id=write.source_id,
            external_ref=write.external_ref,
            title=write.title,
            media_type=write.media_type,
            object_key=write.object_key,
            byte_size=write.byte_size,
            content_hash=write.content_hash,
            ingest_generation=write.ingest_generation,
            source_revision_state=write.source_revision_state,
        )
    )
    await session.flush()
    await content_lock.bump_content_revision(session, (write.base_id,))


async def get_document(
    session: AsyncSession, document_id: uuid.UUID
) -> KnowledgeDocument | None:
    """按 ID 查询文档记录。

    Args: session, document_id。
    """
    found = await session.execute(
        select(KnowledgeDocument).where(KnowledgeDocument.id == document_id)
    )
    return found.scalar_one_or_none()


def _filtered(
    base_id: uuid.UUID, status: str
) -> Select[tuple[KnowledgeDocument]]:
    """构造指定知识库当前版本文档的查询条件。

    Args: base_id, status。
    """
    query = select(KnowledgeDocument).where(
        KnowledgeDocument.base_id == base_id,
        func.coalesce(KnowledgeDocument.source_revision_state, "current")
        == "current",
    )
    return (
        query if not status else query.where(KnowledgeDocument.status == status)
    )


async def has_documents(session: AsyncSession, base_id: uuid.UUID) -> bool:
    """确认库是否有当前文档，包括尚未完成摄取的文档。Args: session, base_id。"""
    rows = await session.execute(select(_filtered(base_id, "").exists()))
    return rows.scalar_one()


async def counts_by_base(
    session: AsyncSession, base_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """批量统计各知识库的当前文档数量（无文档的库不返回）。

    Args: session, base_ids。
    """
    if not base_ids:
        return {}
    rows = await session.execute(
        select(KnowledgeDocument.base_id, func.count())
        .where(
            KnowledgeDocument.base_id.in_(base_ids),
            func.coalesce(KnowledgeDocument.source_revision_state, "current")
            == "current",
        )
        .group_by(KnowledgeDocument.base_id)
    )
    return {base_id: int(count) for base_id, count in rows.all()}


async def ready_summaries_by_base(
    session: AsyncSession,
    base_ids: Sequence[uuid.UUID],
    *,
    preview_limit: int = 20,
) -> dict[uuid.UUID, tuple[int, tuple[str, ...]]]:
    """批量查询各知识库的已就绪文档数与最新标题预览。

    Args: session, base_ids, preview_limit（每库最多返回的标题数）。
    """
    if not base_ids:
        return {}
    ready_docs = (
        select(
            KnowledgeDocument.base_id.label("base_id"),
            KnowledgeDocument.title.label("title"),
            func.row_number()
            .over(
                partition_by=KnowledgeDocument.base_id,
                order_by=(
                    KnowledgeDocument.created_at.desc(),
                    KnowledgeDocument.id.desc(),
                ),
            )
            .label("row_num"),
            func.count()
            .over(partition_by=KnowledgeDocument.base_id)
            .label("total_count"),
        )
        .where(
            KnowledgeDocument.base_id.in_(base_ids),
            KnowledgeDocument.status == "ready",
            func.coalesce(KnowledgeDocument.source_revision_state, "current")
            == "current",
        )
        .cte("ready_docs")
    )
    rows = await session.execute(
        select(
            ready_docs.c.base_id,
            ready_docs.c.total_count,
            ready_docs.c.title,
        )
        .where(ready_docs.c.row_num <= max(1, preview_limit))
        .order_by(ready_docs.c.base_id, ready_docs.c.row_num)
    )
    totals: dict[uuid.UUID, int] = {}
    titles: dict[uuid.UUID, list[str]] = {}
    for base_id, total_count, title in rows.all():
        totals[base_id] = int(total_count)
        titles.setdefault(base_id, []).append(str(title))
    return {
        base_id: (totals[base_id], tuple(titles.get(base_id, ())))
        for base_id in totals
    }


async def list_documents(
    session: AsyncSession,
    base_id: uuid.UUID,
    status: str,
    window: tuple[int, int],
) -> tuple[list[KnowledgeDocument], int]:
    """分页查询文档列表及总数。

    Args: session, base_id, status（空串不筛选）, window（偏移与上限）。
    """
    offset, limit = window
    rows = await session.execute(
        _filtered(base_id, status)
        .order_by(KnowledgeDocument.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    total = await session.execute(
        select(func.count()).select_from(_filtered(base_id, status).subquery())
    )
    return (list(rows.scalars()), int(total.scalar_one()))


async def mark_status(
    session: AsyncSession,
    document_id: uuid.UUID,
    status: str,
    reason: str = "",
) -> int:
    """更新文档状态与失败原因并返回受影响行数。

    Args: session, document_id, status, reason。
    """
    await content_lock.document(session, document_id)
    done = await session.execute(_status_update(document_id, status, reason))
    affected = max(0, cast("CursorResult[Any]", done).rowcount)
    if affected > 0:
        await content_lock.bump_document_revisions(session, (document_id,))
    return affected


def _status_update(document_id: uuid.UUID, status: str, reason: str) -> Update:
    """构造非历史版本文档的状态更新语句。

    Args: document_id, status, reason。
    """
    return (
        update(KnowledgeDocument)
        .where(
            KnowledgeDocument.id == document_id,
            KnowledgeDocument.source_revision_state.is_distinct_from(
                "historical"
            ),
        )
        .values(status=status, failure_reason=reason)
    )


async def mark_ingest_status(
    session: AsyncSession,
    document_id: uuid.UUID,
    generation: uuid.UUID | None,
    status: Literal["chunking", "failed"],
    reason: str = "",
) -> bool:
    """推进当前摄取期次的在途文档。

    Args: session, document_id, generation, status, reason。
    """
    await content_lock.document(session, document_id)
    previous = (
        ("parsing",)
        if status == "chunking"
        else ("pending", "parsing", "chunking", "embedding", "indexing")
    )
    done = await session.execute(
        _status_update(document_id, status, reason).where(
            KnowledgeDocument.ingest_generation.is_not_distinct_from(
                generation
            ),
            KnowledgeDocument.status.in_(previous),
        )
    )
    is_updated = cast("CursorResult[Any]", done).rowcount == 1
    if is_updated:
        await content_lock.bump_document_revisions(session, (document_id,))
    return is_updated


async def claim_ingest(
    session: AsyncSession,
    document_id: uuid.UUID,
    generation: uuid.UUID | None,
) -> KnowledgeDocument | None:
    """认领指定摄取期次的非终态文档并置为解析中状态。

    Args: session, document_id, generation（None 匹配无期次历史记录）。
    """
    await content_lock.document(session, document_id)
    conditions = [
        KnowledgeDocument.id == document_id,
        KnowledgeDocument.status.not_in(("ready", "failed")),
        KnowledgeDocument.source_revision_state.is_distinct_from("historical"),
        (
            KnowledgeDocument.ingest_generation.is_(None)
            if generation is None
            else KnowledgeDocument.ingest_generation == generation
        ),
    ]
    if dialect_name_of(session) == "postgresql":
        statement = (
            update(KnowledgeDocument)
            .where(*conditions)
            .values(status="parsing", failure_reason="")
            .returning(KnowledgeDocument)
        )
        found = await session.execute(statement)
        return found.scalar_one_or_none()
    updated = await update_matching(
        session,
        KnowledgeDocument,
        conditions,
        {"status": "parsing", "failure_reason": ""},
    )
    if updated == 0:
        return None
    await content_lock.bump_document_revisions(session, (document_id,))
    return await session.scalar(
        select(KnowledgeDocument)
        .where(KnowledgeDocument.id == document_id)
        .execution_options(populate_existing=True)
    )


async def mark_deferred(
    session: AsyncSession,
    document_id: uuid.UUID,
    generation: uuid.UUID | None,
    reason: str,
) -> int:
    """将当前摄取期次中解析中的文档退回待处理状态并记录原因。

    Args: session, document_id, generation, reason。
    """
    await content_lock.document(session, document_id)
    statement = (
        update(KnowledgeDocument)
        .where(
            KnowledgeDocument.id == document_id,
            KnowledgeDocument.status == "parsing",
        )
        .values(status="pending", failure_reason=reason)
    )
    statement = statement.where(
        KnowledgeDocument.ingest_generation.is_(None)
        if generation is None
        else KnowledgeDocument.ingest_generation == generation
    )
    done = await session.execute(statement)
    affected = max(0, cast("CursorResult[Any]", done).rowcount)
    if affected > 0:
        await content_lock.bump_document_revisions(session, (document_id,))
    return affected


async def mark_requeued(
    session: AsyncSession,
    document_id: uuid.UUID,
    generation: uuid.UUID | None,
) -> int:
    """将待处理或终态文档重置为待处理并开启新摄取期次。

    Args: session, document_id, generation。
    """
    await content_lock.document(session, document_id)
    done = await session.execute(
        update(KnowledgeDocument)
        .where(
            KnowledgeDocument.id == document_id,
            KnowledgeDocument.status.in_(("pending", "ready", "failed")),
            KnowledgeDocument.source_revision_state.is_distinct_from(
                "historical"
            ),
        )
        .values(
            status="pending",
            failure_reason="",
            ready_at=None,
            ingest_generation=generation,
        )
    )
    affected = max(0, cast("CursorResult[Any]", done).rowcount)
    if affected > 0:
        await content_lock.bump_document_revisions(session, (document_id,))
    return affected


async def mark_ready(
    session: AsyncSession,
    document_id: uuid.UUID,
    chunk_count: int,
    ready_at: datetime,
) -> int:
    """将文档标记为已就绪并记录切块数量与完成时间。

    Args: session, document_id, chunk_count, ready_at。
    """
    await content_lock.document(session, document_id)
    done = await session.execute(
        update(KnowledgeDocument)
        .where(KnowledgeDocument.id == document_id)
        .values(
            status="ready",
            embedding_deferred=False,
            failure_reason="",
            chunk_count=chunk_count,
            ready_at=ready_at,
        )
    )
    affected = max(0, cast("CursorResult[Any]", done).rowcount)
    if affected > 0:
        await content_lock.bump_document_revisions(session, (document_id,))
    return affected


async def delete_document(session: AsyncSession, document_id: uuid.UUID) -> int:
    """删除指定文档记录并返回受影响行数。

    Args: session, document_id。
    """
    await content_lock.document(session, document_id)
    base_id = (
        None
        if dialect_name_of(session) == "postgresql"
        else await session.scalar(
            select(KnowledgeDocument.base_id).where(
                KnowledgeDocument.id == document_id
            )
        )
    )
    if is_split_vector(session):
        chunk_ids = list(
            (
                await session.scalars(
                    select(KnowledgeChunk.id).where(
                        KnowledgeChunk.document_id == document_id
                    )
                )
            ).all()
        )
        await purge_document_vectors(session, (document_id,), chunk_ids)
    done = await session.execute(
        delete(KnowledgeDocument).where(KnowledgeDocument.id == document_id)
    )
    affected = max(0, cast("CursorResult[Any]", done).rowcount)
    if affected > 0 and base_id is not None:
        await content_lock.bump_content_revision(session, (base_id,))
    return affected


async def owned_object_keys(
    session: AsyncSession, keys: Sequence[str]
) -> set[str]:
    """核对已提交文档引用的原件键。Args: session, keys。"""
    found = await session.execute(
        select(KnowledgeDocument.object_key).where(
            KnowledgeDocument.object_key.in_(keys)
        )
    )
    return set(found.scalars())


async def has_content_hash(
    session: AsyncSession, base_id: uuid.UUID, digest: str
) -> bool:
    """确认唯一键冲突确实来自重复正文。Args: session, base_id, digest。"""
    found = await session.execute(
        select(KnowledgeDocument.id)
        .where(
            KnowledgeDocument.base_id == base_id,
            KnowledgeDocument.content_hash == digest,
        )
        .limit(1)
    )
    return found.scalar_one_or_none() is not None

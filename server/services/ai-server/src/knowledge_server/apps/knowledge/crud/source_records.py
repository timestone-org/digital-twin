"""管理来源记录与文档版本之间的关联及可见状态切换。"""

import hashlib
import uuid
from collections.abc import Collection

from sqlalchemy import or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud import content_lock
from knowledge_server.apps.knowledge.crud.milvus_vectors import (
    milvus_has_current_vectors,
)
from knowledge_server.apps.knowledge.crud.session_route import (
    is_split_vector,
    milvus_client_of,
    vector_session_of,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeChunk,
    KnowledgeDocument,
    KnowledgeSourceRecord,
)
from lib.db import (
    RowLockMode,
    dialect_name_of,
    lock_rows,
    upsert_do_nothing,
    utc_now,
)
from lib.utils.ids import uuid7

BATCH_SIZE = 128  # 单批处理的来源记录数


async def claim(
    session: AsyncSession, source: uuid.UUID, record_key: str
) -> KnowledgeSourceRecord:
    """登记来源记录并返回唯一记录对象。

    Args: session, source, record_key。
    """
    digest = hashlib.sha256(record_key.encode("utf-8")).hexdigest()
    await upsert_do_nothing(
        session,
        KnowledgeSourceRecord,
        {
            "id": uuid7(),
            "source_id": source,
            "record_key_hash": digest,
            "record_key": record_key,
        },
        constraint="uq_kb_source_records_identity",
    )
    rows = await session.scalars(
        select(KnowledgeSourceRecord)
        .where(
            KnowledgeSourceRecord.source_id == source,
            KnowledgeSourceRecord.record_key_hash == digest,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return rows.one()


async def by_hash(
    session: AsyncSession, base: uuid.UUID, digest: str
) -> KnowledgeDocument | None:
    """按内容摘要查询知识库中对应的文档快照。

    Args: session, base, digest。
    """
    return await session.scalar(
        select(KnowledgeDocument)
        .where(
            KnowledgeDocument.base_id == base,
            KnowledgeDocument.content_hash == digest,
        )
        .execution_options(populate_existing=True)
    )


async def lock_documents(
    session: AsyncSession, documents: Collection[uuid.UUID]
) -> bool:
    """校验并占用指定的文档记录，返回是否全部可用。

    Args: session, documents。
    """
    if not documents:
        return True
    owned = await session.scalars(
        lock_rows(
            select(KnowledgeDocument.id)
            .where(KnowledgeDocument.id.in_(documents))
            .order_by(KnowledgeDocument.id),
            dialect_name=dialect_name_of(session),
            mode=RowLockMode.NO_KEY_UPDATE,
            is_skip_locked=True,
        )
    )
    return set(owned) == set(documents)


async def refresh_visibility(
    session: AsyncSession, documents: Collection[uuid.UUID]
) -> None:
    """同步来源关联文档的当前与待处理可见状态。

    Args: session, documents。
    """
    if not documents:
        return
    doc_ids = list(set(documents))
    linked = (
        await session.execute(
            select(
                KnowledgeSourceRecord.current_document_id,
                KnowledgeSourceRecord.pending_document_id,
            ).where(
                or_(
                    KnowledgeSourceRecord.current_document_id.in_(doc_ids),
                    KnowledgeSourceRecord.pending_document_id.in_(doc_ids),
                )
            )
        )
    ).all()
    current_ids = {row[0] for row in linked if row[0] is not None}
    pending_ids = {row[1] for row in linked if row[1] is not None}
    rows = (
        await session.execute(
            select(
                KnowledgeDocument.id,
                KnowledgeDocument.base_id,
                KnowledgeDocument.source_revision_state,
            ).where(
                KnowledgeDocument.id.in_(doc_ids),
                KnowledgeDocument.source_revision_state.is_not(None),
            )
        )
    ).all()
    changed_bases: set[uuid.UUID] = set()
    for doc_id, base_id, existing_state in rows:
        desired = (
            "current"
            if doc_id in current_ids
            else "pending" if doc_id in pending_ids else "historical"
        )
        if desired != existing_state:
            await session.execute(
                update(KnowledgeDocument)
                .where(KnowledgeDocument.id == doc_id)
                .values(source_revision_state=desired, updated_at=utc_now())
            )
            changed_bases.add(base_id)
    if changed_bases:
        await content_lock.bump_content_revision(session, changed_bases)


async def publish_ready(
    session: AsyncSession,
    base_id: uuid.UUID,
    document_id: uuid.UUID | None = None,
) -> bool:
    """将指定知识库或文档中已就绪的待发布版本切换为当前版本。

    Args: session, base_id, document_id。
    """
    query = (
        select(KnowledgeSourceRecord)
        .join(
            KnowledgeDocument,
            KnowledgeDocument.id == KnowledgeSourceRecord.pending_document_id,
        )
        .where(
            KnowledgeDocument.base_id == base_id,
            KnowledgeDocument.status == "ready",
        )
        .order_by(KnowledgeSourceRecord.id)
        .limit(BATCH_SIZE)
    )
    if document_id is not None:
        query = query.where(
            KnowledgeSourceRecord.pending_document_id == document_id
        )
    while rows := list((await session.scalars(query)).all()):
        touched = {
            identity
            for row in rows
            for identity in (row.current_document_id, row.pending_document_id)
            if identity is not None
        }
        if not await lock_documents(session, touched):
            return False
        await session.execute(
            update(KnowledgeSourceRecord)
            .where(KnowledgeSourceRecord.id.in_([row.id for row in rows]))
            .values(
                current_document_id=KnowledgeSourceRecord.pending_document_id,
                pending_document_id=None,
                updated_at=utc_now(),
            )
        )
        await refresh_visibility(session, touched)
    return True


async def _has_split_current_vectors(
    session: AsyncSession, document: KnowledgeDocument
) -> bool:
    """在独立向量库模式下核验文档全部知识块是否已有当前向量。

    Args: session, document。
    """
    base = await session.get(KnowledgeBase, document.base_id)
    if (
        base is None
        or base.embedding_space_id is None
        or document.chunk_count <= 0
    ):
        return False
    chunk_ids = list(
        (
            await session.scalars(
                select(KnowledgeChunk.id).where(
                    KnowledgeChunk.document_id == document.id
                )
            )
        ).all()
    )
    if len(chunk_ids) != document.chunk_count:
        return False
    vector_session = vector_session_of(session)
    if base.active_embedding_generation_id is None:
        matched = await vector_session.scalar(
            text(
                "SELECT count(DISTINCT chunk_id) FROM ("
                " SELECT chunk_id, embedding_model"
                " FROM knowledge.kb_chunk_embeddings"
                " UNION ALL"
                " SELECT chunk_id, embedding_model"
                " FROM knowledge.kb_chunk_embeddings_2048"
                ") e WHERE e.chunk_id = ANY(CAST(:chunk_ids AS uuid[]))"
                " AND e.embedding_model = :tag"
            ),
            {
                "chunk_ids": chunk_ids,
                "tag": f"space:{base.embedding_space_id}",
            },
        )
    else:
        matched = await vector_session.scalar(
            text(
                "SELECT count(DISTINCT chunk_id) FROM ("
                " SELECT chunk_id, generation_id"
                " FROM knowledge.kb_generation_embeddings"
                " UNION ALL"
                " SELECT chunk_id, generation_id"
                " FROM knowledge.kb_generation_embeddings_2048"
                ") e WHERE e.generation_id = :generation"
                " AND e.chunk_id = ANY(CAST(:chunk_ids AS uuid[]))"
            ),
            {
                "generation": base.active_embedding_generation_id,
                "chunk_ids": chunk_ids,
            },
        )
    return int(matched or 0) == document.chunk_count


async def has_current_vectors(
    session: AsyncSession, document: KnowledgeDocument
) -> bool:
    """检查指定文档的全部知识块是否已具备当前向量。

    Args: session, document。
    """
    client = milvus_client_of(session)
    if client is not None:
        return await milvus_has_current_vectors(session, client, document)
    if is_split_vector(session):
        return await _has_split_current_vectors(session, document)
    found = await session.scalar(
        text("""
        SELECT b.embedding_space_id IS NOT NULL AND
          (d.chunk_count > 0 AND d.chunk_count=(
             SELECT count(*) FROM knowledge.kb_chunks c
             WHERE c.document_id=d.id AND (
               (b.active_embedding_generation_id IS NULL AND EXISTS (
                 SELECT FROM (
                   SELECT chunk_id, embedding_model
                   FROM knowledge.kb_chunk_embeddings
                   UNION ALL
                   SELECT chunk_id, embedding_model
                   FROM knowledge.kb_chunk_embeddings_2048
                 ) e WHERE e.chunk_id=c.id
                   AND e.embedding_model='space:' || b.embedding_space_id))
               OR EXISTS (
                 SELECT FROM (
                   SELECT chunk_id, generation_id
                   FROM knowledge.kb_generation_embeddings
                   UNION ALL
                   SELECT chunk_id, generation_id
                   FROM knowledge.kb_generation_embeddings_2048
                 ) e WHERE e.generation_id=b.active_embedding_generation_id
                         AND e.chunk_id=c.id
               )
             )))
        FROM knowledge.kb_documents d
        JOIN knowledge.kb_bases b ON b.id=d.base_id
        WHERE d.id=:document
    """),
        {"document": document.id},
    )
    return bool(found)

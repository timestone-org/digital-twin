"""提供知识库数据访问能力，不负责事务提交。"""

import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from typing import Any, cast

from sqlalchemy import delete, func, select, text, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud import content_lock
from knowledge_server.apps.knowledge.crud.milvus_vectors import (
    milvus_unverified_vectors,
)
from knowledge_server.apps.knowledge.crud.session_route import (
    is_split_vector,
    milvus_client_of,
    purge_base_vectors,
    vector_session_of,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeChunk,
    KnowledgeDocument,
    ReembeddingJob,
)
from lib.db import dialect_name_of, update_matching


@dataclass(frozen=True)
class BaseWrite:
    """创建知识库所需的写入参数。"""

    name: str
    description: str
    owner_id: str
    embedding_model: str | None
    dimensions: int | None
    retrieval_strategy: str
    embedding_space_id: str | None = None


async def insert_base(session: AsyncSession, write: BaseWrite) -> KnowledgeBase:
    """插入一条知识库记录并返回该记录。

    Args: session, write。
    """
    row = KnowledgeBase(
        name=write.name,
        description=write.description,
        owner_id=write.owner_id,
        embedding_model=write.embedding_model,
        embedding_space_id=write.embedding_space_id,
        dimensions=write.dimensions,
        retrieval_strategy=write.retrieval_strategy,
    )
    session.add(row)
    await session.flush()
    return row


async def pin_embedding(
    session: AsyncSession, base_id: uuid.UUID, model: str, dimensions: int
) -> None:
    """在知识库未绑定嵌入模型时补充模型与维度配置。

    Args: session, base_id, model, dimensions。
    """
    await session.execute(
        update(KnowledgeBase)
        .where(
            KnowledgeBase.id == base_id,
            KnowledgeBase.embedding_model.is_(None),
        )
        .values(embedding_model=model, dimensions=dimensions)
    )


async def get_base(
    session: AsyncSession, base_id: uuid.UUID
) -> KnowledgeBase | None:
    """按 ID 查询知识库记录。

    Args: session, base_id。
    """
    found = await session.execute(
        select(KnowledgeBase).where(KnowledgeBase.id == base_id)
    )
    return found.scalar_one_or_none()


async def update_metadata(
    session: AsyncSession,
    base_id: uuid.UUID,
    name: str | None,
    description: str | None,
) -> KnowledgeBase | None:
    """只写提交的库名和描述。Args: session, base_id, name, description。"""
    changes: dict[str, str] = {}
    if name is not None:
        changes["name"] = name
    if description is not None:
        changes["description"] = description
    if dialect_name_of(session) == "postgresql":
        return await session.scalar(
            update(KnowledgeBase)
            .where(KnowledgeBase.id == base_id)
            .values(**changes)
            .returning(KnowledgeBase)
            .execution_options(populate_existing=True)
        )
    updated = await update_matching(
        session, KnowledgeBase, (KnowledgeBase.id == base_id,), changes
    )
    if updated == 0:
        return None
    return await session.scalar(
        select(KnowledgeBase)
        .where(KnowledgeBase.id == base_id)
        .execution_options(populate_existing=True)
    )


async def list_bases(
    session: AsyncSession,
    *,
    offset: int,
    limit: int,
    only_ids: Collection[uuid.UUID] | None = None,
) -> tuple[list[KnowledgeBase], int]:
    """分页查询知识库列表及总数。

    Args: session, offset, limit, only_ids（None 不筛选，空集返回空）。
    """
    narrowed = () if only_ids is None else (KnowledgeBase.id.in_(only_ids),)
    rows = await session.execute(
        select(KnowledgeBase)
        .where(*narrowed)
        .order_by(KnowledgeBase.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    total = await session.execute(
        select(func.count()).select_from(KnowledgeBase).where(*narrowed)
    )
    return (list(rows.scalars()), int(total.scalar_one()))


async def names_of(
    session: AsyncSession, base_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, str]:
    """批量查询知识库 ID 对应的名称。

    Args: session, base_ids。
    """
    if not base_ids:
        return {}
    rows = await session.execute(
        select(KnowledgeBase.id, KnowledgeBase.name).where(
            KnowledgeBase.id.in_(base_ids)
        )
    )
    return {one.id: one.name for one in rows}


async def delete_base(session: AsyncSession, base_id: uuid.UUID) -> int:
    """删除指定知识库记录并返回受影响行数。

    Args: session, base_id。
    """
    await content_lock.base(session, base_id)
    if is_split_vector(session):
        doc_ids = list(
            (
                await session.scalars(
                    select(KnowledgeDocument.id).where(
                        KnowledgeDocument.base_id == base_id
                    )
                )
            ).all()
        )
        gen_ids = list(
            (
                await session.scalars(
                    select(ReembeddingJob.id).where(
                        ReembeddingJob.base_id == base_id
                    )
                )
            ).all()
        )
        await purge_base_vectors(
            session,
            base_id,
            document_ids=doc_ids,
            generation_ids=gen_ids,
        )
    done = await session.execute(
        delete(KnowledgeBase).where(KnowledgeBase.id == base_id)
    )
    return max(0, cast("CursorResult[Any]", done).rowcount)


async def unverified_vectors(
    session: AsyncSession, bases: list[uuid.UUID]
) -> set[uuid.UUID]:
    """一次探测缺少历史模型名的库是否确有原索引。Args: session, bases。"""
    if not bases:
        return set()
    client = milvus_client_of(session)
    if client is not None:
        return await milvus_unverified_vectors(session, client, bases)
    if is_split_vector(session):
        chunk_rows = (
            await session.execute(
                select(KnowledgeChunk.base_id, KnowledgeChunk.id)
                .join(
                    KnowledgeDocument,
                    KnowledgeDocument.id == KnowledgeChunk.document_id,
                )
                .where(
                    KnowledgeChunk.base_id.in_(bases),
                    func.coalesce(
                        KnowledgeDocument.source_revision_state, "current"
                    )
                    == "current",
                )
            )
        ).all()
        if not chunk_rows:
            return set()
        chunk_ids = [row[1] for row in chunk_rows]
        found = await vector_session_of(session).scalars(
            text(
                "SELECT DISTINCT base_id FROM knowledge.kb_chunk_embeddings "
                "WHERE base_id = ANY(CAST(:bases AS uuid[])) "
                "AND chunk_id = ANY(CAST(:chunk_ids AS uuid[]))"
            ),
            {"bases": bases, "chunk_ids": chunk_ids},
        )
        return set(found)
    rows = await session.scalars(
        text("""
        SELECT ids.base FROM unnest(CAST(:bases AS uuid[])) ids(base)
        WHERE EXISTS (
            SELECT FROM knowledge.kb_chunk_embeddings e
            JOIN knowledge.kb_chunks c ON c.id=e.chunk_id
            JOIN knowledge.kb_documents d ON d.id=c.document_id
            WHERE e.base_id=ids.base
              AND coalesce(d.source_revision_state, 'current')='current'
        )
    """),
        {"bases": bases},
    )
    return set(rows)

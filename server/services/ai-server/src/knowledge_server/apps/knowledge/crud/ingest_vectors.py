"""单文档暂存向量与活动索引之间的事务内发布。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud.milvus_vectors import (
    MilvusPublishTarget,
    milvus_discard,
    milvus_has_legacy_vectors,
    milvus_stage,
    milvus_write_staged_vectors,
)
from knowledge_server.apps.knowledge.crud.session_route import (
    is_split_vector,
    milvus_client_of,
    vector_session_of,
)
from knowledge_server.apps.knowledge.crud.vector_format import (
    literal,
    vector_statement,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeChunk,
    KnowledgeDocument,
)


async def stage(
    session: AsyncSession,
    document: uuid.UUID,
    attempt: uuid.UUID,
    first: int,
    vectors: Sequence[list[float]],
) -> None:
    """以原文序号暂存本批向量。

    Args: session, document, attempt, first, vectors。
    """
    if not vectors:
        return
    client = milvus_client_of(session)
    if client is not None:
        await milvus_stage(client, document, attempt, first, vectors)
        return
    statement = text("""
        INSERT INTO knowledge.kb_ingest_vectors
            (document_id,attempt,ordinal,embedding)
        VALUES(:doc,:attempt,:ordinal,CAST(:vector AS knowledge.vector))
    """)
    await vector_session_of(session).execute(
        vector_statement(statement, len(vectors[0])),
        [
            {
                "doc": document,
                "attempt": attempt,
                "ordinal": first + n,
                "vector": literal(v),
            }
            for n, v in enumerate(vectors)
        ],
    )


async def has_legacy_vectors(session: AsyncSession, base: uuid.UUID) -> bool:
    """检查是否存在来源未认证的原索引。

    Args: session, base。
    """
    client = milvus_client_of(session)
    if client is not None:
        return await milvus_has_legacy_vectors(session, client, base)
    if is_split_vector(session):
        chunk_ids = list(
            (
                await session.scalars(
                    select(KnowledgeChunk.id)
                    .join(
                        KnowledgeDocument,
                        KnowledgeDocument.id == KnowledgeChunk.document_id,
                    )
                    .where(
                        KnowledgeChunk.base_id == base,
                        KnowledgeDocument.source_revision_state.is_distinct_from(
                            "historical"
                        ),
                    )
                )
            ).all()
        )
        if not chunk_ids:
            return False
        return bool(
            await vector_session_of(session).scalar(
                text(
                    "SELECT EXISTS("
                    "SELECT 1 FROM knowledge.kb_chunk_embeddings "
                    "WHERE base_id = :base "
                    "AND chunk_id = ANY(CAST(:chunk_ids AS uuid[]))"
                    ")"
                ),
                {"base": base, "chunk_ids": chunk_ids},
            )
        )
    return bool(
        await session.scalar(
            text("""SELECT EXISTS(
        SELECT FROM knowledge.kb_chunk_embeddings e
        JOIN knowledge.kb_chunks c ON c.id=e.chunk_id
        JOIN knowledge.kb_documents d ON d.id=c.document_id
        WHERE e.base_id=:base
          AND d.source_revision_state IS DISTINCT FROM 'historical'
    )"""),
            {"base": base},
        )
    )


# 写入原索引表的 SQL 语句
_ORIGINAL = text("""
          WITH copied AS (
            INSERT INTO knowledge.kb_chunk_embeddings
                (chunk_id,base_id,embedding,embedding_model)
            SELECT c.id,c.base_id,s.embedding,:tag
            FROM knowledge.kb_chunks c JOIN knowledge.kb_ingest_vectors s
              ON c.document_id=s.document_id AND c.ordinal=s.ordinal
            WHERE c.document_id=:doc AND c.base_id=:base AND s.attempt=:attempt
            ON CONFLICT (chunk_id) DO UPDATE SET
              embedding=excluded.embedding,
              embedding_model=excluded.embedding_model,
              updated_at=now()
            RETURNING 1
          ) SELECT count(*) FROM copied
        """)
# 写入代次索引表的 SQL 语句
_GENERATION = text("""
          WITH copied AS (
            INSERT INTO knowledge.kb_generation_embeddings
                (generation_id,chunk_id,embedding)
            SELECT :generation,c.id,s.embedding
            FROM knowledge.kb_chunks c JOIN knowledge.kb_ingest_vectors s
              ON c.document_id=s.document_id AND c.ordinal=s.ordinal
            WHERE c.document_id=:doc AND c.base_id=:base AND s.attempt=:attempt
            ON CONFLICT (generation_id,chunk_id) DO UPDATE
              SET embedding=excluded.embedding
            RETURNING 1
          ) SELECT count(*) FROM copied
        """)


@dataclass(frozen=True)
class VectorTarget:
    """暂存向量要写入的空间和索引代次。"""

    generation: uuid.UUID | None
    tag: str
    dimensions: int


# 分库写入原索引表的 SQL 语句
_SPLIT_ORIGINAL = text("""
          WITH mapping AS (
            SELECT ordinal, chunk_id
            FROM unnest(
              CAST(:ordinals AS integer[]), CAST(:chunk_ids AS uuid[])
            ) AS mapped(ordinal, chunk_id)
          ), copied AS (
            INSERT INTO knowledge.kb_chunk_embeddings
                (chunk_id,base_id,embedding,embedding_model)
            SELECT m.chunk_id,:base,s.embedding,:tag
            FROM mapping m JOIN knowledge.kb_ingest_vectors s
              ON m.ordinal=s.ordinal
            WHERE s.document_id=:doc AND s.attempt=:attempt
            ON CONFLICT (chunk_id) DO UPDATE SET
              embedding=excluded.embedding,
              embedding_model=excluded.embedding_model,
              updated_at=now()
            RETURNING 1
          ) SELECT count(*) FROM copied
        """)
# 分库写入代次索引表的 SQL 语句
_SPLIT_GENERATION = text("""
          WITH mapping AS (
            SELECT ordinal, chunk_id
            FROM unnest(
              CAST(:ordinals AS integer[]), CAST(:chunk_ids AS uuid[])
            ) AS mapped(ordinal, chunk_id)
          ), copied AS (
            INSERT INTO knowledge.kb_generation_embeddings
                (generation_id,chunk_id,embedding)
            SELECT :generation,m.chunk_id,s.embedding
            FROM mapping m JOIN knowledge.kb_ingest_vectors s
              ON m.ordinal=s.ordinal
            WHERE s.document_id=:doc AND s.attempt=:attempt
            ON CONFLICT (generation_id,chunk_id) DO UPDATE
              SET embedding=excluded.embedding
            RETURNING 1
          ) SELECT count(*) FROM copied
        """)


async def write_staged_vectors(
    session: AsyncSession,
    base: uuid.UUID,
    document: uuid.UUID,
    attempt: uuid.UUID,
    target: VectorTarget,
) -> int:
    """按原文序号连接新块并把向量写入活动代次。

    Args: session, base, document, attempt, target。
    """
    client = milvus_client_of(session)
    if client is not None:
        return await milvus_write_staged_vectors(
            session,
            client,
            base,
            document,
            attempt,
            MilvusPublishTarget(
                generation=target.generation,
                tag=target.tag,
                dimensions=target.dimensions,
            ),
        )
    if is_split_vector(session):
        rows = (
            await session.execute(
                select(KnowledgeChunk.ordinal, KnowledgeChunk.id).where(
                    KnowledgeChunk.document_id == document,
                    KnowledgeChunk.base_id == base,
                )
            )
        ).all()
        if not rows:
            return 0
        statement = (
            _SPLIT_ORIGINAL if target.generation is None else _SPLIT_GENERATION
        )
        n = await vector_session_of(session).scalar(
            vector_statement(statement, target.dimensions),
            {
                "base": base,
                "doc": document,
                "attempt": attempt,
                "tag": target.tag,
                "generation": target.generation,
                "ordinals": [int(row[0]) for row in rows],
                "chunk_ids": [row[1] for row in rows],
            },
        )
        return int(n or 0)
    statement = _ORIGINAL if target.generation is None else _GENERATION
    n = await session.scalar(
        vector_statement(statement, target.dimensions),
        {
            "base": base,
            "doc": document,
            "attempt": attempt,
            "tag": target.tag,
            "generation": target.generation,
        },
    )
    return int(n or 0)


async def discard(
    session: AsyncSession,
    document: uuid.UUID,
    attempt: uuid.UUID,
    dimensions: int,
) -> None:
    """仅清理本轮暂存。

    Args: session, document, attempt, dimensions。
    """
    client = milvus_client_of(session)
    if client is not None:
        await milvus_discard(client, document, attempt, dimensions)
        return
    statement = text(
        "DELETE FROM knowledge.kb_ingest_vectors "
        "WHERE document_id=:doc AND attempt=:attempt"
    )
    await vector_session_of(session).execute(
        vector_statement(statement, dimensions),
        {"doc": document, "attempt": attempt},
    )

"""提供知识库向量存储访问会话的透明路由键、解析、级联清理与配对工厂。"""

import uuid
from collections.abc import Sequence

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud.milvus_vectors import (
    milvus_purge_base_vectors,
    milvus_purge_chunk_vectors,
    milvus_purge_document_vectors,
)
from knowledge_server.vector_session import (
    MILVUS_CLIENT_KEY,
    VECTOR_SESSION_KEY,
    SessionFactory,
    is_milvus_vector,
    is_split_vector,
    milvus_client_of,
    paired_session_factory,
    vector_session_of,
)
from lib.db import after_commit

__all__ = [
    "MILVUS_CLIENT_KEY",
    "VECTOR_SESSION_KEY",
    "SessionFactory",
    "is_milvus_vector",
    "is_split_vector",
    "milvus_client_of",
    "paired_session_factory",
    "purge_base_vectors",
    "purge_chunk_vectors",
    "purge_document_vectors",
    "vector_session_of",
]


async def purge_chunk_vectors(
    session: AsyncSession, chunk_ids: Sequence[uuid.UUID]
) -> None:
    """分库模式下从全部块与代际向量存储清理指定知识块向量。

    Args: session, chunk_ids。
    """
    if not chunk_ids or not is_split_vector(session):
        return
    client = milvus_client_of(session)
    if client is not None:
        chunk_snapshot = tuple(chunk_ids)

        async def _purge_milvus_chunks() -> None:
            """事务提交后清理指定知识块对应的 Milvus 向量。"""
            await milvus_purge_chunk_vectors(client, chunk_snapshot)

        after_commit(session, _purge_milvus_chunks)
        return
    ids = list(chunk_ids)
    vector_session = vector_session_of(session)
    for table in (
        "kb_chunk_embeddings",
        "kb_chunk_embeddings_2048",
        "kb_generation_embeddings",
        "kb_generation_embeddings_2048",
    ):
        await vector_session.execute(
            text(
                f"DELETE FROM knowledge.{table} "  # noqa: S608  # 内部白名单表名
                "WHERE chunk_id = ANY(CAST(:chunk_ids AS uuid[]))"
            ),
            {"chunk_ids": ids},
        )


async def purge_document_vectors(
    session: AsyncSession,
    document_ids: Sequence[uuid.UUID],
    chunk_ids: Sequence[uuid.UUID],
) -> None:
    """分库模式下清理已删除文档关联的全部向量与入库暂存向量。

    Args: session, document_ids, chunk_ids。
    """
    if not is_split_vector(session):
        return
    client = milvus_client_of(session)
    if client is not None:
        if not document_ids and not chunk_ids:
            return
        document_snapshot = tuple(document_ids)
        chunk_snapshot = tuple(chunk_ids)

        async def _purge_milvus_documents() -> None:
            """事务提交后清理指定文档与分块对应的 Milvus 向量。"""
            await milvus_purge_document_vectors(
                client, document_snapshot, chunk_snapshot
            )

        after_commit(session, _purge_milvus_documents)
        return
    await purge_chunk_vectors(session, chunk_ids)
    if not document_ids:
        return
    ids = list(document_ids)
    vector_session = vector_session_of(session)
    for table in ("kb_ingest_vectors", "kb_ingest_vectors_2048"):
        await vector_session.execute(
            text(
                f"DELETE FROM knowledge.{table} "  # noqa: S608  # 内部白名单表名
                "WHERE document_id = ANY(CAST(:document_ids AS uuid[]))"
            ),
            {"document_ids": ids},
        )


async def purge_base_vectors(
    session: AsyncSession,
    base_id: uuid.UUID,
    *,
    document_ids: Sequence[uuid.UUID],
    generation_ids: Sequence[uuid.UUID],
) -> None:
    """分库模式下清理已删除知识库的全部向量存储数据。

    Args: session, base_id, document_ids, generation_ids。
    """
    if not is_split_vector(session):
        return
    client = milvus_client_of(session)
    if client is not None:
        document_snapshot = tuple(document_ids)
        generation_snapshot = tuple(generation_ids)

        async def _purge_milvus_base() -> None:
            """事务提交后清理已删除知识库对应的全部 Milvus 向量。"""
            await milvus_purge_base_vectors(
                client,
                base_id,
                document_ids=document_snapshot,
                generation_ids=generation_snapshot,
            )

        after_commit(session, _purge_milvus_base)
        return
    vector_session = vector_session_of(session)
    for table in ("kb_chunk_embeddings", "kb_chunk_embeddings_2048"):
        await vector_session.execute(
            text(
                f"DELETE FROM knowledge.{table} "  # noqa: S608  # 内部白名单表名
                "WHERE base_id = :base_id"
            ),
            {"base_id": base_id},
        )
    if generation_ids:
        generations = list(generation_ids)
        for table in (
            "kb_generation_embeddings",
            "kb_generation_embeddings_2048",
        ):
            await vector_session.execute(
                text(
                    f"DELETE FROM knowledge.{table} "  # noqa: S608  # 内部白名单表名
                    "WHERE generation_id = ANY(CAST(:generation_ids AS uuid[]))"
                ),
                {"generation_ids": generations},
            )
    if document_ids:
        documents = list(document_ids)
        for table in ("kb_ingest_vectors", "kb_ingest_vectors_2048"):
            await vector_session.execute(
                text(
                    f"DELETE FROM knowledge.{table} "  # noqa: S608  # 内部白名单表名
                    "WHERE document_id = ANY(CAST(:document_ids AS uuid[]))"
                ),
                {"document_ids": documents},
            )

"""提供知识库向量存储访问会话的透明路由键、解析、级联清理与配对工厂。"""

import uuid
from collections.abc import AsyncGenerator, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import cast

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud.milvus_vectors import (
    milvus_purge_base_vectors,
    milvus_purge_chunk_vectors,
    milvus_purge_document_vectors,
)
from lib.db import (
    AsyncMilvusClient,
    Database,
    after_commit,
    register_paired_session,
)

VECTOR_SESSION_KEY = "knowledge.vector_session"  # 独立向量库会话上下文键
MILVUS_CLIENT_KEY = "knowledge.milvus_client"  # Milvus 向量客户端上下文键

SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]


def vector_session_of(session: AsyncSession) -> AsyncSession:
    """返回知识库向量读写会话，未绑定独立向量库时沿用主会话。

    Args: session。
    """
    info: object = getattr(session, "info", None)
    if not isinstance(info, Mapping):
        return session
    bound: object = cast("Mapping[object, object]", info).get(
        VECTOR_SESSION_KEY
    )
    return bound if isinstance(bound, AsyncSession) else session


def milvus_client_of(session: AsyncSession) -> AsyncMilvusClient | None:
    """返回绑定到会话上下文的 Milvus 客户端，未绑定时返回空值。

    Args: session。
    """
    info: object = getattr(session, "info", None)
    if not isinstance(info, Mapping):
        return None
    bound: object = cast("Mapping[object, object]", info).get(MILVUS_CLIENT_KEY)
    return bound if isinstance(bound, AsyncMilvusClient) else None


def is_milvus_vector(session: AsyncSession) -> bool:
    """判断当前会话是否通过 Milvus 存储知识库向量。Args: session。"""
    return milvus_client_of(session) is not None


def is_split_vector(session: AsyncSession) -> bool:
    """判断当前会话是否与独立向量存储分离。Args: session。"""
    return vector_session_of(session) is not session or is_milvus_vector(
        session
    )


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


def paired_session_factory(
    relational: Database,
    vector: Database | None,
    *,
    milvus_client: AsyncMilvusClient | None = None,
) -> SessionFactory:
    """构造配对关系库与向量存储的会话工厂。

    Args: relational, vector, milvus_client。
    """
    if milvus_client is not None:

        @asynccontextmanager
        async def opened_milvus() -> AsyncGenerator[AsyncSession]:
            """打开关系库会话并在会话上下文中绑定 Milvus 向量客户端。"""
            async with relational.session() as session:
                session.info[MILVUS_CLIENT_KEY] = milvus_client
                yield session

        return opened_milvus
    if vector is None or vector is relational:
        return relational.session

    @asynccontextmanager
    async def opened() -> AsyncGenerator[AsyncSession]:
        """打开向量库外层与关系库内层会话，使关系库提交失败时向量库自动回滚。"""
        async with (
            vector.session() as vector_session,
            relational.session() as session,
        ):
            session.info[VECTOR_SESSION_KEY] = vector_session
            register_paired_session(session, vector_session)
            yield session

    return opened

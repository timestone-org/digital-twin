"""提供知识库向量存储访问会话的透明路由键、解析、级联清理与配对工厂。"""

import uuid
from collections.abc import AsyncGenerator, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import cast

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database, register_paired_session

VECTOR_SESSION_KEY = "knowledge.vector_session"  # 独立向量库会话上下文键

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


def is_split_vector(session: AsyncSession) -> bool:
    """判断当前会话是否与独立向量库会话分离。Args: session。"""
    return vector_session_of(session) is not session


async def purge_chunk_vectors(
    session: AsyncSession, chunk_ids: Sequence[uuid.UUID]
) -> None:
    """分库模式下从全部块与代际向量表清理指定知识块向量。

    Args: session, chunk_ids。
    """
    if not chunk_ids or not is_split_vector(session):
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
    """分库模式下清理已删除知识库的全部 6 张向量表数据。

    Args: session, base_id, document_ids, generation_ids。
    """
    if not is_split_vector(session):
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
    relational: Database, vector: Database
) -> SessionFactory:
    """构造配对关系库与向量库事务的会话工厂，确保关系库先于向量库提交。

    Args: relational, vector。
    """
    if vector is relational:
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

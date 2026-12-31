"""提供点位向量服务的会话打开、空间加载、嵌入调用与尽力清理封装。"""

import uuid
from collections.abc import Sequence
from contextlib import AsyncExitStack
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import AsyncMilvusClient
from llmcore.embedding_wire import EmbeddingRequest
from platform_server.ai_client import AiClient
from platform_server.apps.collect.crud.point_semantic_milvus import (
    purge_point_embeddings_milvus,
)
from platform_server.apps.collect.crud.point_semantic_split import (
    purge_point_embeddings,
)
from platform_server.apps.collect.services.point_catalog import SessionSource

PointSessions = SessionSource  # 异步数据库会话工厂协议别名


@dataclass(frozen=True)
class PointEmbeddingProfile:
    """当前生效的点位嵌入模型空间配置。"""

    client: AiClient
    signature: str
    purpose: str | None = None
    provider_name: str | None = None
    model_name: str | None = None
    dimensions: int | None = None
    is_fallback: bool = False


async def open_point_sessions(
    stack: AsyncExitStack,
    database: PointSessions,
    vector_database: PointSessions | None,
    vector_client: AsyncMilvusClient | None = None,
) -> tuple[AsyncSession, AsyncSession]:
    """按是否分库打开关系库与向量库会话。

    Args: stack, database, vector_database, vector_client。
    """
    session = await stack.enter_async_context(database.session())
    if (
        vector_client is not None
        or vector_database is None
        or vector_database is database
    ):
        return session, session
    vector_session = await stack.enter_async_context(vector_database.session())
    return session, vector_session


async def purge_point_embeddings_best_effort(
    session: AsyncSession,
    vector_session: AsyncSession | None,
    vector_client: AsyncMilvusClient | None,
    point_ids: Sequence[uuid.UUID],
) -> Exception | None:
    """在独立向量库模式下尽力清理已删点位的嵌入记录并返回失败异常。

    Args: session, vector_session, vector_client, point_ids。
    """
    if not point_ids:
        return None
    if vector_client is not None:
        try:
            await purge_point_embeddings_milvus(vector_client, point_ids)
        except Exception as error:
            return error
        return None
    if vector_session is None or vector_session is session:
        return None
    try:
        await purge_point_embeddings(vector_session, point_ids)
        await vector_session.commit()
    except Exception as error:
        await vector_session.rollback()
        return error
    return None


async def load_profile(client: AiClient | None) -> PointEmbeddingProfile | None:
    """加载当前分配的嵌入模型空间。Args: client。"""
    if client is None:
        return None
    space = await client.space()
    if space is None:
        return None
    return PointEmbeddingProfile(
        client=client,
        signature=space.signature,
        purpose=space.purpose,
        provider_name=space.provider_name,
        model_name=space.model_name,
        dimensions=space.dimensions,
        is_fallback=space.is_fallback,
    )


async def embed_texts(
    profile: PointEmbeddingProfile, texts: list[str]
) -> list[list[float]]:
    """按当前空间配置批量生成文本向量。Args: profile, texts。"""
    return await profile.client.embed(
        EmbeddingRequest(signature=profile.signature, texts=texts)
    )

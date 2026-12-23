"""提供知识库关系与向量会话上下文键及只读路由判定辅助。"""

from collections.abc import Mapping
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import AsyncMilvusClient

VECTOR_SESSION_KEY = "knowledge.vector_session"  # 独立向量库会话上下文键
MILVUS_CLIENT_KEY = "knowledge.milvus_client"  # Milvus 向量客户端上下文键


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

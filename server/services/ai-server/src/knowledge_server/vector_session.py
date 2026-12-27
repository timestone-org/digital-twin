"""提供知识库关系与向量会话上下文键、路由判定及配对会话工厂。"""

from collections.abc import AsyncGenerator, Callable, Mapping
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import AsyncMilvusClient, Database, register_paired_session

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

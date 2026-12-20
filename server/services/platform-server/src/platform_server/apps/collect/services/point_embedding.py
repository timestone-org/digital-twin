"""提供点位向量服务的空间加载与文本嵌入调用封装。"""

from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from llmcore.embedding_wire import EmbeddingRequest
from platform_server.ai_client import AiClient


class PointSessions(Protocol):
    """异步数据库会话创建协议。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        """创建异步数据库会话上下文。"""
        ...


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

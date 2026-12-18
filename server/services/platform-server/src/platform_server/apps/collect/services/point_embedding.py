"""调用受保护的向量接口，不接收模型密钥。"""

from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from llmcore.embedding_wire import EmbeddingRequest
from platform_server.ai_client import AiClient


class PointSessions(Protocol):
    """索引与查询的短事务工厂。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]: ...


@dataclass(frozen=True)
class PointEmbeddingProfile:
    client: AiClient
    signature: str
    purpose: str | None = None
    provider_name: str | None = None
    model_name: str | None = None
    dimensions: int | None = None
    is_fallback: bool = False


async def load_profile(client: AiClient | None) -> PointEmbeddingProfile | None:
    """获取当前空间或明确未分配。Args: client。"""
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
    """按原指纹校验批次。Args: profile, texts。"""
    return await profile.client.embed(
        EmbeddingRequest(signature=profile.signature, texts=texts)
    )

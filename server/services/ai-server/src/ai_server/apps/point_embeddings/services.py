"""提供点位嵌入空间解析与文本向量化能力，见 ADR-0055。"""

import asyncio
import hashlib
import math
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers.services import build_catalog
from lib.crypto import SecretCipher
from llmcore.catalog import ModelCatalog
from llmcore.endpoints import EmbeddingEndpoint
from llmcore.openai_embedding import build_openai_embedding

POINT_EMBEDDING_PURPOSE = "platform.embedding"  # 点位嵌入默认用途标识
FALLBACK_EMBEDDING_PURPOSE = "knowledge.embedding"  # 备选嵌入用途标识
EMBEDDING_PURPOSE = POINT_EMBEDDING_PURPOSE  # 当前点位嵌入用途标识
EMBEDDING_TIMEOUT_S = 8.0  # 单次嵌入请求超时秒数
EMBEDDING_BATCH_SIZE = 10  # 单批嵌入最大文本条数
CHUNK_CHARS = 256  # 单段文本最大字符数


class PointSessions(Protocol):
    """提供异步数据库会话工厂协议。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        """提供异步数据库会话上下文。"""
        ...


@dataclass(frozen=True)
class PointEmbeddingProfile:
    """描述点位嵌入空间端点与非敏感身份信息。"""

    endpoint: EmbeddingEndpoint
    signature: str
    purpose: str = POINT_EMBEDDING_PURPOSE
    provider_name: str | None = None
    model_name: str | None = None
    dimensions: int | None = None
    is_fallback: bool = False


def resolve_profile(catalog: ModelCatalog) -> PointEmbeddingProfile | None:
    """根据模型目录解析点位嵌入配置。Args: catalog。"""
    has_dedicated = catalog.assigned(POINT_EMBEDDING_PURPOSE) is not None
    purpose = (
        POINT_EMBEDDING_PURPOSE if has_dedicated else FALLBACK_EMBEDDING_PURPOSE
    )
    endpoint = catalog.embedding_endpoint(
        purpose, timeout_s=EMBEDDING_TIMEOUT_S
    )
    resolved = catalog.resolve(purpose)
    if endpoint is None or resolved is None:
        return None
    identity = ":".join(
        (
            resolved.provider.id,
            endpoint.base_url,
            endpoint.model,
            str(endpoint.dimensions),
        )
    )
    if endpoint.source_dimensions is not None:
        identity += f":matryoshka-prefix-v1:{endpoint.source_dimensions}"
    return PointEmbeddingProfile(
        endpoint=endpoint,
        signature=hashlib.sha256(identity.encode()).hexdigest(),
        purpose=purpose,
        provider_name=resolved.provider.name,
        model_name=endpoint.model,
        dimensions=endpoint.dimensions,
        is_fallback=not has_dedicated,
    )


async def load_profile(
    database: PointSessions, cipher: SecretCipher | None
) -> PointEmbeddingProfile | None:
    """加载当前已分配的点位嵌入配置。Args: database, cipher。"""
    async with database.session() as session:
        wire = await build_catalog(session, cipher=cipher)
    return resolve_profile(ModelCatalog.from_wire(wire.model_dump()))


def normalized(vector: list[float]) -> list[float]:
    """校验并对向量执行单位归一化。Args: vector。"""
    if not vector or not all(math.isfinite(value) for value in vector):
        raise ValueError("嵌入向量含非法数值")
    norm = math.sqrt(sum(value * value for value in vector))
    if not math.isfinite(norm) or norm == 0:
        raise ValueError("嵌入向量不可归一化")
    return [value / norm for value in vector]


async def embed_texts(
    profile: PointEmbeddingProfile, texts: list[str]
) -> list[list[float]]:
    """将一组文本转换为嵌入向量。Args: profile, texts。"""
    adapter = build_openai_embedding(profile.endpoint)
    if adapter is None:
        raise ValueError("没有可用的嵌入档")
    chunks = [
        [
            text[start : start + CHUNK_CHARS]
            for start in range(0, len(text), CHUNK_CHARS)
        ]
        or [""]
        for text in texts
    ]
    flat = [part for parts in chunks for part in parts]
    try:
        vectors: list[list[float]] = []
        for start in range(0, len(flat), EMBEDDING_BATCH_SIZE):
            part_inputs = flat[start : start + EMBEDDING_BATCH_SIZE]
            async with asyncio.timeout(EMBEDDING_TIMEOUT_S):
                part_vectors = await adapter.embed(part_inputs)
            if len(part_vectors) != len(part_inputs):
                raise ValueError("嵌入结果数量不匹配")
            vectors.extend(part_vectors)
        result: list[list[float]] = []
        offset = 0
        for parts in chunks:
            batch = [
                normalized(vector)
                for vector in vectors[offset : offset + len(parts)]
            ]
            result.append(
                normalized(
                    [
                        sum(values) / len(batch)
                        for values in zip(*batch, strict=True)
                    ]
                )
            )
            offset += len(parts)
        return result
    finally:
        await adapter.client.close()

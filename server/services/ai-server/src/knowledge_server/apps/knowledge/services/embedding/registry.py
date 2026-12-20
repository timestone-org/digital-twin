"""提供嵌入器的适配器封装与构建入口。"""

from collections.abc import Sequence
from dataclasses import dataclass

from openai import OpenAIError

from knowledge_server.apps.knowledge.services.embedding.ports import (
    Embedder,
    EmbeddingSpace,
    EmbeddingUnavailable,
    NullEmbedder,
)
from llmcore import (
    DynamicEmbeddingAdapter,
    EmbeddingAdapter,
    build_openai_embedding,
)
from llmcore.embedding_snapshot import EmbeddingBatch
from llmcore.endpoints import EmbeddingEndpoint
from llmcore.errors import classified
from llmcore.ports import SnapshotEmbeddingAdapter


@dataclass(frozen=True)
class RemoteEmbedder:
    """将远程嵌入适配器封装为统一嵌入器接口。"""

    adapter: EmbeddingAdapter
    max_input_tokens: int  # 单次输入最大 token 数

    @property
    def id(self) -> str:
        """返回当前嵌入器的来源标识。"""
        return self.adapter.id

    @property
    def model(self) -> str | None:
        """返回当前使用的模型名称，不可用时为空。"""
        return self.adapter.model if self.can_embed else None

    @property
    def dimensions(self) -> int:
        """返回输出向量维度。"""
        return self.adapter.dimensions

    @property
    def can_embed(self) -> bool:
        """返回当前嵌入器是否已就绪。"""
        return self.adapter.is_ready

    @property
    def space(self) -> EmbeddingSpace | None:
        """返回当前可用的嵌入空间信息。"""
        adapter = self.adapter
        if not isinstance(adapter, SnapshotEmbeddingAdapter):
            return None
        identity, model = adapter.identity, adapter.model
        if not identity or not model or not adapter.is_ready:
            return None
        return EmbeddingSpace(identity, model, adapter.dimensions)

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """执行批量向量化并返回含空间快照的结果。Args: texts。"""
        if not isinstance(self.adapter, SnapshotEmbeddingAdapter):
            raise EmbeddingUnavailable("嵌入适配器无法核验向量来源")
        try:
            return await self.adapter.embed_batch(texts)
        except OpenAIError as error:
            raise classified(error) from error

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """将输入文本序列转换为向量列表。

        Args: texts。
        """
        try:
            return await self.adapter.embed(texts)
        except OpenAIError as error:
            raise classified(error) from error


def build_embedder(
    endpoint: EmbeddingEndpoint | None, max_input_tokens: int
) -> Embedder:
    """根据静态端点配置构建嵌入器实例。

    Args: endpoint, max_input_tokens。
    """
    made = build_openai_embedding(endpoint)
    if made is None:
        return NullEmbedder()
    return RemoteEmbedder(adapter=made, max_input_tokens=max_input_tokens)


def build_dynamic_embedder(
    adapter: DynamicEmbeddingAdapter, max_input_tokens: int
) -> Embedder:
    """根据动态端点适配器构建嵌入器实例。

    Args: adapter, max_input_tokens。
    """
    return RemoteEmbedder(adapter=adapter, max_input_tokens=max_input_tokens)

"""提供基于模型目录与固定空间身份的嵌入适配器解析与调用能力。"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from openai import AsyncOpenAI, DefaultAsyncHttpxClient, OpenAIError

from knowledge_server.apps.knowledge.services.embedding.ports import (
    EmbeddingSpace,
    EmbeddingUnavailable,
)
from knowledge_server.llm_purposes import PURPOSE_EMBEDDING
from llmcore import OpenAiCompatEmbeddingAdapter
from llmcore.catalog import (
    MODEL_KIND_EMBEDDING,
    ModelCatalog,
    ModelSpec,
    ProviderSpec,
)
from llmcore.catalog_client import CatalogSource
from llmcore.embedding_snapshot import EmbeddingBatch, embedding_identity
from llmcore.endpoints import EmbeddingEndpoint
from llmcore.errors import classified


@dataclass(frozen=True)
class Binding:
    """表示已解析的嵌入端点及其来源标识。"""

    endpoint: EmbeddingEndpoint
    source: str

    @property
    def space(self) -> EmbeddingSpace:
        """返回当前绑定对应的嵌入空间标识。"""
        end = self.endpoint
        return EmbeddingSpace(
            embedding_identity(
                end.base_url,
                end.model,
                end.dimensions,
                self.source,
                source_dimensions=end.source_dimensions,
            ),
            end.model,
            end.dimensions,
        )


@dataclass(frozen=True)
class CatalogTransport:
    """管理嵌入端点发现与向量请求转发的传输层。"""

    catalog: CatalogSource
    configured: Callable[[], EmbeddingEndpoint | None]
    timeout_s: float
    http: DefaultAsyncHttpxClient = field(
        default_factory=DefaultAsyncHttpxClient, repr=False
    )

    def _registered(
        self, provider: ProviderSpec, model: ModelSpec
    ) -> Binding | None:
        """将模型目录项封装为嵌入端点绑定。

        Args: provider, model。
        """
        ep = ModelCatalog.embedding_on(
            provider, model, timeout_s=self.timeout_s
        )
        return Binding(ep, "catalog:" + provider.id) if ep else None

    def find(self, identity: str | None) -> Binding | None:
        """按用途分配或固定嵌入空间身份查找可用绑定。Args: identity。"""
        catalog = self.catalog.snapshot()
        if identity is None:
            chosen = catalog.resolve(PURPOSE_EMBEDDING)
            if chosen is not None:
                bound = self._registered(chosen.provider, chosen.model)
                if bound is not None:
                    return bound
        else:
            for provider in catalog.providers:
                for model in provider.models_of(MODEL_KIND_EMBEDDING):
                    bound = self._registered(provider, model)
                    if bound is not None and bound.space.identity == identity:
                        return bound
        endpoint = self.configured()
        if endpoint is None:
            return None
        fallback = Binding(endpoint, "configured")
        return (
            fallback
            if identity is None or fallback.space.identity == identity
            else None
        )

    async def embed(
        self, binding: Binding, texts: Sequence[str]
    ) -> EmbeddingBatch:
        """使用指定端点绑定执行批量向量化请求。Args: binding, texts。"""
        end = binding.endpoint
        client = AsyncOpenAI(
            base_url=end.base_url,
            api_key=end.api_key.get_secret_value(),
            timeout=end.timeout_s,
            max_retries=0,
            http_client=self.http,
        )
        adapter = OpenAiCompatEmbeddingAdapter(
            client,
            end.model,
            end.dimensions,
            id=binding.source,
            source_dimensions=end.source_dimensions,
        )
        try:
            return await adapter.embed_batch(texts)
        except OpenAIError as error:
            raise classified(error) from error


@dataclass(frozen=True)
class CatalogEmbedder:
    """支持动态目录解析与空间绑定的嵌入器。"""

    transport: CatalogTransport
    max_input_tokens: int
    bound_identity: str | None = None
    id: str = "openai-compat"

    @property
    def space(self) -> EmbeddingSpace | None:
        """返回当前解析到的嵌入空间。"""
        selected = self.transport.find(self.bound_identity)
        return selected.space if selected else None

    @property
    def can_embed(self) -> bool:
        """返回当前是否存在可用的嵌入空间。"""
        return self.space is not None

    @property
    def dimensions(self) -> int:
        """返回当前嵌入空间的向量维度。"""
        selected = self.space
        return selected.dimensions if selected else 0

    @property
    def model(self) -> str | None:
        """返回当前嵌入空间的模型名称。"""
        selected = self.space
        return selected.model if selected else None

    def for_space(self, identity: str) -> "CatalogEmbedder | None":
        """返回绑定至指定嵌入空间身份的嵌入器实例。Args: identity。"""
        if self.transport.find(identity) is None:
            return None
        return CatalogEmbedder(self.transport, self.max_input_tokens, identity)

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """刷新目录并执行批量向量化，返回含来源快照的结果。Args: texts。"""
        await self.transport.catalog.refresh()
        binding = self.transport.find(self.bound_identity)
        if binding is None:
            raise EmbeddingUnavailable("已发布模型当前不可用")
        return await self.transport.embed(binding, texts)

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """批量将文本转换为向量列表。Args: texts。"""
        return (await self.embed_batch(texts)).vectors


async def close_embedding(embedder: object) -> None:
    """关闭嵌入器持有的共享网络资源。Args: embedder。"""
    if isinstance(embedder, CatalogEmbedder):
        await embedder.transport.http.aclose()

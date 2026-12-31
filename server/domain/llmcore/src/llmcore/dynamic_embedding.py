"""提供按动态端点解析执行文本向量化的适配器。"""

from collections.abc import Awaitable, Callable, Sequence

from openai import AsyncOpenAI

from llmcore.embedding_snapshot import EmbeddingBatch, embedding_identity
from llmcore.endpoints import EmbeddingEndpoint
from llmcore.errors import ModelDisabled
from llmcore.openai_embedding import (
    EMBEDDING_SOURCE,
    OpenAiCompatEmbeddingAdapter,
)

EndpointOf = Callable[[], EmbeddingEndpoint | None]
Refresh = Callable[[], Awaitable[object]]


class DynamicEmbeddingAdapter:
    """按动态解析的端点执行文本嵌入。"""

    def __init__(
        self,
        *,
        resolve: EndpointOf,
        refresh: Refresh | None = None,
        id: str = EMBEDDING_SOURCE,
    ) -> None:
        """初始化动态嵌入适配器。

        Args: resolve, refresh, id。
        """
        self._resolve = resolve
        self._refresh = refresh
        self._id = id
        self._built: OpenAiCompatEmbeddingAdapter | None = None
        self._built_for: EmbeddingEndpoint | None = None
        self._retired: list[OpenAiCompatEmbeddingAdapter] = []
        self._in_flight: dict[int, int] = {}

    @property
    def id(self) -> str:
        """嵌入来源标识。"""
        return self._id

    @property
    def is_ready(self) -> bool:
        """当前是否存在可用端点。"""
        return self._resolve() is not None

    @property
    def model(self) -> str | None:
        """当前端点使用的模型名称。"""
        endpoint = self._resolve()
        return None if endpoint is None else endpoint.model

    @property
    def dimensions(self) -> int:
        """当前端点的输出向量维数。"""
        endpoint = self._resolve()
        return 0 if endpoint is None else endpoint.dimensions

    @property
    def identity(self) -> str | None:
        """当前端点对应的向量空间标识。"""
        endpoint = self._resolve()
        return None if endpoint is None else self._identity_of(endpoint)

    def _identity_of(self, endpoint: EmbeddingEndpoint) -> str:
        """计算给定端点对应的向量空间标识。

        Args: endpoint。
        """
        return embedding_identity(
            endpoint.base_url,
            endpoint.model,
            endpoint.dimensions,
            self.id,
            source_dimensions=endpoint.source_dimensions,
        )

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """将文本序列转换为对应向量列表。

        Args: texts。
        """
        return (await self.embed_batch(texts)).vectors

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """批量计算文本向量并返回附带空间标识的结果。

        Args: texts。
        """
        if self._refresh is not None:
            await self._refresh()
        endpoint = self._resolve()
        if endpoint is None:
            raise ModelDisabled("这套部署没有接嵌入档")
        adapter = self._adapter_for(endpoint)
        key = id(adapter)
        self._in_flight[key] = self._in_flight.get(key, 0) + 1
        try:
            await self._close_idle_retired()
            vectors = await adapter.embed(texts)
        finally:
            remaining = self._in_flight[key] - 1
            if remaining <= 0:
                self._in_flight.pop(key, None)
            else:
                self._in_flight[key] = remaining
            await self._close_idle_retired()
        return EmbeddingBatch(
            self._identity_of(endpoint), endpoint.model, vectors
        )

    async def aclose(self) -> None:
        """关闭适配器持有的全部底层客户端连接。"""
        adapters = list(self._retired)
        self._retired.clear()
        if self._built is not None:
            adapters.append(self._built)
            self._built = None
            self._built_for = None
        for adapter in adapters:
            await adapter.client.close()

    async def _close_idle_retired(self) -> None:
        """关闭已无在途请求的旧客户端连接。"""
        if not self._retired:
            return
        idle: list[OpenAiCompatEmbeddingAdapter] = []
        still_busy: list[OpenAiCompatEmbeddingAdapter] = []
        for retired in self._retired:
            if self._in_flight.get(id(retired), 0) == 0:
                idle.append(retired)
            else:
                still_busy.append(retired)
        self._retired = still_busy
        for retired in idle:
            await retired.client.close()

    def _adapter_for(
        self, endpoint: EmbeddingEndpoint
    ) -> OpenAiCompatEmbeddingAdapter:
        """获取或创建指定端点对应的底层嵌入适配器。

        Args: endpoint。
        """
        if self._built is None or self._built_for != endpoint:
            if self._built is not None:
                self._retired.append(self._built)
            self._built = OpenAiCompatEmbeddingAdapter(
                client=AsyncOpenAI(
                    base_url=endpoint.base_url,
                    api_key=endpoint.api_key.get_secret_value(),
                    timeout=endpoint.timeout_s,
                    max_retries=0,
                ),
                model=endpoint.model,
                dimensions=endpoint.dimensions,
                id=self._id,
                source_dimensions=endpoint.source_dimensions,
            )
            self._built_for = endpoint
        return self._built

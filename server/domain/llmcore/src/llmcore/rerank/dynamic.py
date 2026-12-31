"""提供按运行期端点解析函数调用重排服务的动态适配器。"""

from collections.abc import Awaitable, Callable, Sequence

import httpx

from llmcore.endpoints import RerankEndpoint
from llmcore.rerank.client import RERANK_SOURCE, HttpReranker
from llmcore.rerank.ports import RerankScore, RerankUnavailable
from llmcore.rerank.registry import dialect_of

EndpointOf = Callable[[], RerankEndpoint | None]
Refresh = Callable[[], Awaitable[object]]


class DynamicRerankAdapter:
    """根据动态解析的端点与方言执行候选文档重排。"""

    def __init__(
        self,
        *,
        resolve: EndpointOf,
        refresh: Refresh | None = None,
        id: str = RERANK_SOURCE,
    ) -> None:
        """初始化动态重排适配器。

        Args: resolve, refresh, id。
        """
        self._resolve = resolve
        self._refresh = refresh
        self._id = id
        self._client: httpx.AsyncClient | None = None

    @property
    def id(self) -> str:
        """返回当前重排来源的标识。"""
        return self._id

    @property
    def is_ready(self) -> bool:
        """返回当前是否可解析出可用重排端点。"""
        return self._resolve() is not None

    @property
    def model(self) -> str | None:
        """返回当前端点配置的模型名称，未接入时为 None。"""
        endpoint = self._resolve()
        return None if endpoint is None else endpoint.model

    @property
    def dialect(self) -> str:
        """返回当前端点配置的重排方言码，未接入时为空串。"""
        endpoint = self._resolve()
        return "" if endpoint is None else endpoint.dialect

    async def rerank(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """按与查询的相关度重排候选文档并返回得分列表。

        Args: query, documents, top_n。
        """
        if self._refresh is not None:
            await self._refresh()
        endpoint = self._resolve()
        if endpoint is None:
            raise RerankUnavailable("这套部署没有接重排档")
        return await self._reranker_for(endpoint).rerank(
            query, documents, top_n=top_n
        )

    async def aclose(self) -> None:
        """关闭底层共享 HTTP 客户端。"""
        client = self._client
        if client is None:
            return
        self._client = None
        await client.aclose()

    def _reranker_for(self, endpoint: RerankEndpoint) -> HttpReranker:
        """按给定端点与方言创建单次重排客户端。

        Args: endpoint。
        """
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=endpoint.timeout_s)
        return HttpReranker(
            client=self._client,
            endpoint=endpoint,
            dialect=dialect_of(endpoint.dialect),
            id=self._id,
        )

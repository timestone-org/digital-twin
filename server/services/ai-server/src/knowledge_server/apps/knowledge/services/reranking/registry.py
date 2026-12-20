"""提供重排服务的远程适配器包装、构建与资源释放能力。"""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass

from knowledge_server.apps.knowledge.services.reranking.ports import (
    Reranker,
    RerankFailed,
)
from lib.errors import AppError
from lib.resilience import BreakerOpen, CircuitBreaker
from llmcore.rerank import (
    DynamicRerankAdapter,
    RerankScore,
    UnknownRerankDialect,
)

Refresh = Callable[[], Awaitable[object]]


@dataclass(frozen=True)
class RemoteReranker:
    """封装远程重排服务并统一异常契约。"""

    adapter: DynamicRerankAdapter
    breaker: CircuitBreaker
    refresh: Refresh | None = None

    @property
    def id(self) -> str:
        """返回重排来源标识。"""
        return self.adapter.id

    @property
    def model(self) -> str | None:
        """返回当前使用的模型名称；未配置时为空。"""
        return self.adapter.model

    @property
    def can_rerank(self) -> bool:
        """返回当前是否具备重排能力。"""
        return self.adapter.is_ready

    @property
    def is_failing(self) -> bool:
        """返回当前重排服务是否处于不可用状态。"""
        return self.breaker.state != "closed"

    async def rerank(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """对给定文档执行重排。Args: query, documents, top_n。"""
        try:
            probe_token = self.breaker.guard()
        except BreakerOpen as error:
            raise RerankFailed("重排端点暂时不可用") from error
        try:
            return await self._ask(query, documents, top_n=top_n)
        except BaseException:
            if probe_token is not None:
                self.breaker.release_probe(probe_token)
            raise

    async def _ask(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """调用底层重排能力并更新可用性状态。

        Args: query, documents, top_n。
        """
        try:
            made = await self.adapter.rerank(query, documents, top_n=top_n)
        except UnknownRerankDialect as error:
            raise RerankFailed(str(error)) from error
        except AppError as error:
            if error.is_retryable:
                self.breaker.record_failure(type(error).__name__)
            raise RerankFailed(error.message) from error
        self.breaker.record_success()
        return made


def build_reranker(
    adapter: DynamicRerankAdapter,
    breaker: CircuitBreaker,
    *,
    refresh: Refresh | None = None,
) -> Reranker:
    """构建支持动态解析端点的重排服务实例。

    Args: adapter, breaker, refresh。
    """
    return RemoteReranker(adapter=adapter, breaker=breaker, refresh=refresh)


async def close_reranker(reranker: object) -> None:
    """关闭重排服务持有的网络资源。Args: reranker。"""
    if isinstance(reranker, RemoteReranker):
        await reranker.adapter.aclose()

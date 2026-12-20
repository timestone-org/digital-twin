"""定义文档重排扩展点的协议、异常与空实现。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from llmcore.rerank import RerankScore


class RerankFailed(RuntimeError):
    """表示本次文档重排未能完成。"""


@runtime_checkable
class Reranker(Protocol):
    """定义文档重排服务契约。"""

    @property
    def id(self) -> str:
        """返回重排来源标识。"""
        ...

    @property
    def model(self) -> str | None:
        """返回当前使用的模型名称；未配置时为空。"""
        ...

    @property
    def can_rerank(self) -> bool:
        """返回当前是否具备重排能力。"""
        ...

    @property
    def is_failing(self) -> bool:
        """返回当前重排服务是否处于不可用状态。"""
        ...

    async def rerank(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """按相关度对文档重排并返回降序结果。Args: query, documents, top_n。"""
        ...


@dataclass(frozen=True)
class NullReranker:
    """表示未配置重排能力时的空实现。"""

    id: str = "none"
    model: str | None = None
    can_rerank: bool = False
    is_failing: bool = False

    async def rerank(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """恒定抛出异常以表示未配置重排能力。

        Args: query, documents, top_n。
        """
        del query, documents, top_n
        raise RerankFailed("这套部署没有接重排档")

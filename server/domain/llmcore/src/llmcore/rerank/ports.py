"""定义重排服务的异常、值对象、方言描述符与重排器协议。"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

from llmcore.errors import ModelDisabled


class RerankUnavailable(ModelDisabled):
    """表示当前部署未接入可用的重排服务。"""

    code = 52207


@dataclass(frozen=True)
class RerankScore:
    """表示单条候选文档的重排索引与相关度得分。"""

    index: int
    score: float


class RerankShapeUnreadable(ValueError):
    """表示重排端点响应不符合当前方言预期结构。"""


@dataclass(frozen=True)
class RerankQuery:
    """封装单次重排请求的输入参数。"""

    model: str
    query: str
    documents: tuple[str, ...]
    top_n: int


@dataclass(frozen=True)
class RerankDialect:
    """描述重排协议的路径、请求体构造与响应解析契约。"""

    code: str
    path: str
    body_of: Callable[[RerankQuery], dict[str, Any]]
    scores_of: Callable[[object, int], list[RerankScore]]


@runtime_checkable
class Reranker(Protocol):
    """定义重排来源的统一协议。"""

    @property
    def id(self) -> str:
        """返回重排来源的标识。"""
        ...

    @property
    def is_ready(self) -> bool:
        """返回当前是否具备执行重排的条件。"""
        ...

    @property
    def model(self) -> str | None:
        """返回当前重排使用的模型名称，未接入时为 None。"""
        ...

    async def rerank(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """按与查询的相关度降序返回候选文档的下标与得分。

        Args: query, documents, top_n。
        """
        ...

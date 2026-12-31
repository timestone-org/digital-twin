"""定义重排服务的异常、值对象与方言描述符。"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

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

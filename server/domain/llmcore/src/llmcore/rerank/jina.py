"""提供 Jina 兼容重排协议的请求构造与响应解析。"""

from typing import Any, cast

from llmcore.rerank.ports import RerankQuery, RerankScore
from llmcore.rerank.rows import scores_of_rows

DIALECT_JINA = "jina"  # Jina 兼容重排方言码

PATH = "rerank"  # 重排接口相对路径
_SCORE_KEYS = ("relevance_score", "score")  # 响应中按序读取分数的键名


def body_of(ask: RerankQuery) -> dict[str, Any]:
    """构造 Jina 兼容重排接口的请求体。

    Args: ask。
    """
    return {
        "model": ask.model,
        "query": ask.query,
        "documents": list(ask.documents),
        "top_n": ask.top_n,
    }


def scores_of(body: object, size: int) -> list[RerankScore]:
    """解析 Jina 兼容重排接口的响应并输出排序得分。

    Args: body, size。
    """
    rows = body
    if isinstance(body, dict):
        rows = cast("dict[str, object]", body).get("results")
    return scores_of_rows(rows, score_keys=_SCORE_KEYS, size=size)

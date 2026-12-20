"""提供 DashScope 原生 text-rerank 协议的请求构造与响应解析。"""

from typing import Any, cast

from llmcore.rerank.ports import RerankQuery, RerankScore
from llmcore.rerank.rows import scores_of_rows

DIALECT_DASHSCOPE = "dashscope"  # DashScope 重排方言码

PATH = "services/rerank/text-rerank/text-rerank"  # 原生面重排相对路径
_SCORE_KEYS = ("relevance_score",)  # 响应中读取分数的键名


def body_of(ask: RerankQuery) -> dict[str, Any]:
    """构造 DashScope 重排接口的请求体。

    Args: ask。
    """
    return {
        "model": ask.model,
        "input": {"query": ask.query, "documents": list(ask.documents)},
        "parameters": {"top_n": ask.top_n, "return_documents": False},
    }


def scores_of(body: object, size: int) -> list[RerankScore]:
    """解析 DashScope 重排接口的响应并输出排序得分。

    Args: body, size。
    """
    if not isinstance(body, dict):
        return scores_of_rows(None, score_keys=_SCORE_KEYS, size=size)
    output = cast("dict[str, object]", body).get("output")
    rows = (
        cast("dict[str, object]", output).get("results")
        if isinstance(output, dict)
        else None
    )
    return scores_of_rows(rows, score_keys=_SCORE_KEYS, size=size)

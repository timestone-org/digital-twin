"""提供候选宽度计算与重排结果应用能力。"""

from collections.abc import Sequence
from dataclasses import replace

from knowledge_server.apps.knowledge.services.reranking import (
    Reranker,
    RerankFailed,
)
from knowledge_server.apps.knowledge.services.retrieval.ports import Hit
from lib.logging import get_logger

_logger = get_logger("knowledge.rerank")

RERANK_WIDEN = 3  # 重排候选扩召倍数
RERANK_MAX_CANDIDATES = 60  # 单次重排最大候选数

RERANK_FAILED_NOTE = "重排这一步没做成，本次按融合名次给出"  # 重排失败提示


def candidate_width(limit: int) -> int:
    """根据最终条数计算送入重排的候选数量。Args: limit。"""
    return min(limit * RERANK_WIDEN, RERANK_MAX_CANDIDATES)


async def reranked(
    reranker: Reranker, query: str, hits: Sequence[Hit], limit: int
) -> tuple[tuple[Hit, ...], str]:
    """对候选结果执行重排并截断，返回结果与说明。

    Args: reranker, query, hits, limit。
    """
    rows = tuple(hits)
    if not reranker.can_rerank or not rows:
        return (rows[:limit], "")
    try:
        scored = await reranker.rerank(
            query, [one.text for one in rows], top_n=limit
        )
    except RerankFailed as error:
        _logger.warning(
            "knowledge_rerank_skipped",
            "重排没做成，本次按融合名次给出",
            reason=str(error),
        )
        return (rows[:limit], RERANK_FAILED_NOTE)
    made = [
        replace(
            rows[one.index],
            score=one.score,
            why=f"{rows[one.index].why}；重排 {one.score:.4f}",
        )
        for one in scored
        if one.score > 0
    ]
    return (tuple(made[:limit]), "")

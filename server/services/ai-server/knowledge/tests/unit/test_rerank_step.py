"""验证重排步骤的候选扩召、结果排序、零分过滤与失败回退。"""

import uuid
from collections.abc import Sequence

import pytest

from knowledge_server.apps.knowledge.services.parsing import Locator
from knowledge_server.apps.knowledge.services.reranking import (
    NullReranker,
    RerankFailed,
)
from knowledge_server.apps.knowledge.services.retrieval import (
    RERANK_FAILED_NOTE,
    RERANK_MAX_CANDIDATES,
    RERANK_WIDEN,
    Hit,
    candidate_width,
    reranked,
)
from llmcore.rerank import RerankScore


class _Reranker:
    """可预置返回分数或异常的重排替身。"""

    def __init__(
        self,
        scores: list[RerankScore] | None = None,
        *,
        can_rerank: bool = True,
        raises: Exception | None = None,
    ) -> None:
        """配置重排替身行为。Args: scores, can_rerank, raises。"""
        self.id = "remote-rerank"
        self.model = "rerank-1"
        self.can_rerank = can_rerank
        self.scores = scores or []
        self.raises = raises
        self.asked: list[tuple[str, list[str], int]] = []

    async def rerank(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """记录请求并返回预置分数或异常。Args: query, documents, top_n。"""
        self.asked.append((query, list(documents), top_n))
        if self.raises is not None:
            raise self.raises
        return self.scores


def _hit(text: str, score: float = 0.5) -> Hit:
    """构造检索命中条目。Args: text, score。"""
    return Hit(
        chunk_id=uuid.uuid4(),
        document_id=uuid.uuid4(),
        document_title="手册.md",
        text=text,
        heading_path="冷却水",
        locator=Locator(page=1),
        score=score,
        why="余弦 0.5",
    )


def test_the_candidate_width_is_wider_than_what_is_asked_for() -> None:
    """验证候选召回宽度按倍率大于目标返回数。"""
    assert candidate_width(5) == 5 * RERANK_WIDEN


def test_the_candidate_width_is_capped() -> None:
    """验证候选召回宽度受上限约束。"""
    assert candidate_width(50) == RERANK_MAX_CANDIDATES


async def test_an_absent_lane_just_truncates_and_says_nothing() -> None:
    """验证未启用重排时按原顺序截断且不附带降级说明。"""
    rows = [_hit("甲"), _hit("乙"), _hit("丙")]
    hits, note = await reranked(NullReranker(), "问", rows, 2)
    assert [one.text for one in hits] == ["甲", "乙"]
    assert note == ""


async def test_an_empty_batch_never_reaches_the_endpoint() -> None:
    """验证空候选列表不会触发重排调用。"""
    lane = _Reranker([])
    hits, note = await reranked(lane, "问", [], 3)
    assert hits == ()
    assert note == ""
    assert lane.asked == []


async def test_the_new_order_wins_and_carries_its_score() -> None:
    """验证重排成功时按新顺序与新分数返回结果。"""
    rows = [_hit("甲"), _hit("乙"), _hit("丙")]
    lane = _Reranker(
        [
            RerankScore(index=2, score=0.91),
            RerankScore(index=0, score=0.42),
            RerankScore(index=1, score=0.11),
        ]
    )
    hits, note = await reranked(lane, "出口温度", rows, 2)
    assert [one.text for one in hits] == ["丙", "甲"]
    assert hits[0].score == pytest.approx(0.91)
    assert "重排" in hits[0].why
    assert note == ""
    assert lane.asked == [("出口温度", ["甲", "乙", "丙"], 2)]


async def test_a_zero_scored_candidate_is_not_returned() -> None:
    """验证重排得分为零的候选不会出现在结果中。"""
    rows = [_hit("甲"), _hit("乙")]
    lane = _Reranker(
        [RerankScore(index=0, score=0.7), RerankScore(index=1, score=0.0)]
    )
    hits, _note = await reranked(lane, "问", rows, 5)
    assert [one.text for one in hits] == ["甲"]


async def test_a_failed_rerank_falls_back_and_says_so() -> None:
    """验证重排失败时回退原顺序并返回降级说明。"""
    rows = [_hit("甲"), _hit("乙"), _hit("丙")]
    lane = _Reranker(raises=RerankFailed("端点未响应"))
    hits, note = await reranked(lane, "问", rows, 2)
    assert [one.text for one in hits] == ["甲", "乙"]
    assert note == RERANK_FAILED_NOTE

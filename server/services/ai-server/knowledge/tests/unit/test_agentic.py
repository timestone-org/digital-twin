"""验证带补检的智能体检索循环、重排与事务边界契约。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field

import pytest

from knowledge_server.apps.knowledge.services.llm import (
    AnswerUnavailable,
    NullAnswerer,
)
from knowledge_server.apps.knowledge.services.parsing import Locator
from knowledge_server.apps.knowledge.services.reranking import RerankFailed
from knowledge_server.apps.knowledge.services.retrieval import (
    RERANK_FAILED_NOTE,
    Agentic,
    Hit,
    RetrievalRequest,
    RetrievalResult,
    RetrievalUnavailable,
)
from llmcore.rerank import RerankScore


@dataclass
class _Answerer:
    """按系统提示词返回预设结果的模拟回答模型。"""

    queries: str = '["出口温度", "冷却水"]'
    grade: str = "no"
    answer: str = "出口温度不得高于 65 ℃ [1]"
    can_answer: bool = True
    seen: list[tuple[str, str]] = field(default_factory=list)

    async def complete(self, system: str, user: str) -> str:
        """记录输入并返回预设的改写、判定或回答结果。

        Args: system, user。
        """
        self.seen.append((system, user))
        if "改写检索式" in system:
            return self.queries
        if "够不够" in system:
            return self.grade
        return self.answer


@dataclass
class _Session:
    """记录事务开启与提交状态的模拟数据库会话。"""

    is_open: bool = False
    commits: int = 0
    info: dict[object, object] = field(default_factory=dict)

    def in_transaction(self) -> bool:
        """返回当前是否处于打开事务中。"""
        return self.is_open

    async def commit(self) -> None:
        """模拟提交当前事务并累加提交次数。"""
        self.is_open = False
        self.commits += 1


@dataclass
class _Hybrid:
    """按调用顺序返回预设批次结果的模拟混合检索器。"""

    batches: list[tuple[Hit, ...]] = field(default_factory=list)
    calls: int = 0

    async def retrieve(
        self, session: object, request: RetrievalRequest
    ) -> RetrievalResult:
        """返回下一批模拟命中结果并标记会话进入事务。

        Args: session, request。
        """
        del request
        if isinstance(session, _Session):
            session.is_open = True
        made = (
            self.batches[self.calls] if self.calls < len(self.batches) else ()
        )
        self.calls += 1
        return RetrievalResult(hits=made, strategy="hybrid")


def _hit(text: str, score: float = 0.9) -> Hit:
    """构造测试用检索命中片段。

    Args: text, score。
    """
    return Hit(
        chunk_id=uuid.uuid4(),
        document_id=uuid.uuid4(),
        document_title="手册.md",
        text=text,
        heading_path="冷却水",
        locator=Locator(page=12),
        score=score,
        why="余弦 0.9",
    )


def _agentic(hybrid: _Hybrid, answerer: _Answerer) -> Agentic:
    """使用模拟检索器与模拟模型构建待测智能体检索器。

    Args: hybrid, answerer。
    """
    return Agentic(
        hybrid=hybrid,  # pyright: ignore[reportArgumentType]
        answerer=answerer,  # pyright: ignore[reportArgumentType]
    )


def _request() -> RetrievalRequest:
    """构造默认检索请求对象。"""
    return RetrievalRequest(base_id=uuid.uuid4(), query="出口温度多少", limit=3)


async def test_no_model_means_this_strategy_is_unavailable() -> None:
    """验证缺少回答模型时检索策略显式报告不可用。"""
    made = _agentic(_Hybrid(), _Answerer())
    absent = Agentic(hybrid=made.hybrid, answerer=NullAnswerer())
    with pytest.raises(RetrievalUnavailable):
        await absent.retrieve(
            _Session(), _request()
        )  # pyright: ignore[reportArgumentType]


async def test_it_stops_as_soon_as_the_grader_says_enough() -> None:
    """验证判定结果足够时检索循环立即结束。"""
    hybrid = _Hybrid(batches=[(_hit("甲"),)])
    made = await _agentic(hybrid, _Answerer(grade="yes")).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert made.rounds == 1
    assert made.is_complete is True


async def test_it_keeps_going_while_the_grader_says_not_enough() -> None:
    """验证判定结果不足时检索循环继续补检至轮数上限。"""
    hybrid = _Hybrid(batches=[(_hit("甲"),), (_hit("乙"),), (_hit("丙"),)])
    made = await _agentic(hybrid, _Answerer(grade="no")).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert made.rounds == 3


async def test_hitting_the_ceiling_says_so() -> None:
    """验证达到轮数上限时标记未完成并说明原因。"""
    hybrid = _Hybrid(batches=[(_hit(str(one)),) for one in range(9)])
    made = await _agentic(hybrid, _Answerer(grade="no")).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert made.rounds == 3
    assert made.is_complete is False
    assert "轮数上限" in made.note


async def test_every_rewritten_query_really_runs() -> None:
    """验证改写得到的每条检索式均被执行。"""
    hybrid = _Hybrid(batches=[(_hit("甲"),), (_hit("乙"),)])
    await _agentic(hybrid, _Answerer(grade="yes")).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert hybrid.calls == 2


async def test_a_broken_rewrite_falls_back_to_the_original_question() -> None:
    """验证改写结果无法解析时仍使用原问题完成检索。"""
    hybrid = _Hybrid(batches=[(_hit("甲"),)])
    made = await _agentic(
        hybrid, _Answerer(queries="模型今天不想回 JSON", grade="yes")
    ).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert hybrid.calls == 1
    assert made.hits


async def test_the_same_chunk_never_comes_back_twice() -> None:
    """验证多轮召回的同一片段仅保留一份。"""
    same = _hit("甲")
    hybrid = _Hybrid(batches=[(same,), (same,)])
    made = await _agentic(hybrid, _Answerer(grade="no")).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert len(made.hits) == 1


async def test_no_hits_means_no_answer() -> None:
    """验证无命中片段时不生成回答内容。"""
    made = await _agentic(_Hybrid(), _Answerer(grade="no")).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert made.answer == ""
    assert made.hits == ()


async def test_the_answer_prompt_numbers_the_snippets_from_one() -> None:
    """验证生成回答的提示词按序从 1 开始为片段编号。"""
    answerer = _Answerer(grade="yes")
    hybrid = _Hybrid(batches=[(_hit("甲", 0.9), _hit("乙", 0.8))])
    await _agentic(hybrid, answerer).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    prompt = answerer.seen[-1][1]
    assert "[1] 手册.md" in prompt
    assert prompt.index("[1]") < prompt.index("[2]")


async def test_the_null_answerer_raises_by_name() -> None:
    """验证空回答模型调用时抛出不可用异常。"""
    with pytest.raises(AnswerUnavailable):
        await NullAnswerer().complete("s", "u")


class _Reranker:
    """返回预设分数或抛出异常的模拟重排器。"""

    def __init__(
        self,
        scores: list[RerankScore] | None = None,
        *,
        raises: Exception | None = None,
    ) -> None:
        """初始化模拟重排器返回分数或待抛出异常。

        Args: scores, raises。
        """
        self.id = "remote-rerank"
        self.model = "rerank-1"
        self.can_rerank = True
        self.scores = scores or []
        self.raises = raises
        self.asked: list[str] = []

    async def rerank(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """记录查询并返回预设重排分数或抛出异常。

        Args: query, documents, top_n。
        """
        del documents, top_n
        self.asked.append(query)
        if self.raises is not None:
            raise self.raises
        return self.scores


async def test_the_pool_is_reranked_once_against_the_original_question() -> (
    None
):
    """验证候选片段依据原始问题执行重排。"""
    hybrid = _Hybrid(batches=[(_hit("甲", 0.9), _hit("乙", 0.8))])
    lane = _Reranker(
        [RerankScore(index=1, score=0.95), RerankScore(index=0, score=0.10)]
    )
    made = await Agentic(
        hybrid=hybrid,  # pyright: ignore[reportArgumentType]
        answerer=_Answerer(grade="yes"),  # pyright: ignore[reportArgumentType]
        reranker=lane,  # pyright: ignore[reportArgumentType]
    ).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert lane.asked == ["出口温度多少"]
    assert [one.text for one in made.hits] == ["乙", "甲"]


async def test_a_failed_rerank_still_answers_and_says_what_happened() -> None:
    """验证重排失败时仍能作答并在备注中说明失败原因。"""
    hybrid = _Hybrid(batches=[(_hit("甲", 0.9), _hit("乙", 0.8))])
    made = await Agentic(
        hybrid=hybrid,  # pyright: ignore[reportArgumentType]
        answerer=_Answerer(grade="yes"),  # pyright: ignore[reportArgumentType]
        reranker=_Reranker(  # pyright: ignore[reportArgumentType]
            raises=RerankFailed("端点未响应")
        ),
    ).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert [one.text for one in made.hits] == ["甲", "乙"]
    assert made.answer
    assert RERANK_FAILED_NOTE in made.note


@dataclass
class _WatchingAnswerer(_Answerer):
    """记录每次模型调用期间事务是否仍处于开启状态的模拟模型。"""

    session: _Session = field(default_factory=_Session)
    open_during_calls: list[bool] = field(default_factory=list)

    async def complete(self, system: str, user: str) -> str:
        """记录会话事务状态后委派父类返回预设结果。

        Args: system, user。
        """
        self.open_during_calls.append(self.session.in_transaction())
        return await super().complete(system, user)


async def test_no_transaction_stays_open_across_a_model_call() -> None:
    """验证调用回答模型期间不保持打开的数据库事务。"""
    session = _Session(is_open=True)
    answerer = _WatchingAnswerer(grade="no", session=session)
    hybrid = _Hybrid(batches=[(_hit("甲"),), (_hit("乙"),), (_hit("丙"),)])
    await _agentic(hybrid, answerer).retrieve(
        session,  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert answerer.open_during_calls
    assert not any(answerer.open_during_calls)


async def test_a_retry_round_is_told_what_was_already_tried() -> None:
    """验证补检轮次的改写请求包含已尝试查询与已有命中信息。"""
    answerer = _Answerer(grade="no")
    hybrid = _Hybrid(batches=[(_hit("甲"),), (_hit("乙"),), (_hit("丙"),)])
    await _agentic(hybrid, answerer).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    rewrites = [
        user for system, user in answerer.seen if "改写检索式" in system
    ]
    assert len(rewrites) >= 2
    assert "出口温度" not in rewrites[0].replace("出口温度多少", "")
    assert "出口温度" in rewrites[1].replace("出口温度多少", "")
    assert "手册.md" in rewrites[1]


async def test_a_round_that_finds_nothing_new_ends_the_loop() -> None:
    """验证本轮未发现新片段时提前终止补检循环。"""
    same = _hit("甲")
    hybrid = _Hybrid(batches=[(same,), (same,), (same,)])
    made = await _agentic(hybrid, _Answerer(grade="no")).retrieve(
        _Session(),  # pyright: ignore[reportArgumentType]
        _request(),
    )
    assert made.rounds == 2
    assert made.is_complete is False

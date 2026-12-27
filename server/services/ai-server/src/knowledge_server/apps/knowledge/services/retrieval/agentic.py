"""提供支持多轮改写补检与引用合成的检索策略。"""

import json
from dataclasses import dataclass, field
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.services.llm import (
    Answerer,
    ResponderAnswerer,
)
from knowledge_server.apps.knowledge.services.released import released
from knowledge_server.apps.knowledge.services.reranking import (
    NullReranker,
    RemoteReranker,
    Reranker,
)
from knowledge_server.apps.knowledge.services.retrieval.hybrid import Hybrid
from knowledge_server.apps.knowledge.services.retrieval.ports import (
    Hit,
    RetrievalRequest,
    RetrievalResult,
    RetrievalUnavailable,
)
from knowledge_server.apps.knowledge.services.retrieval.reranked import (
    candidate_width,
    reranked,
)

AGENTIC = "agentic"  # 多轮补检策略名称

MAX_ROUNDS = 3  # 最大检索轮数
MAX_QUERIES = 3  # 单轮最大检索式数量

_CEILING_NOTE = "到了轮数上限，这批资料可能没覆盖全"  # 达到轮数上限提示
_STALLED_NOTE = "再查一轮也没有新资料，这批资料可能没覆盖全"  # 无新增结果提示

_REWRITE_SYSTEM = (  # 检索式改写系统提示词
    "你在为一个工业资料知识库改写检索式。把用户的问题拆成 1-3 条**互不重复**"
    "的检索式，每条尽量短。设备编号、型号、标准号要原样保留——它们在向量空间"
    "里几乎没有区分度，只能靠字面命中。只回一个 JSON 数组，别的什么都不要写。"
)
_GRADE_SYSTEM = (  # 充分性判定系统提示词
    "你在判断一批资料片段够不够回答一个问题。只回 yes 或 no，别的什么都不要写。"
    "够就回 yes。不够就回 no——宁可多查一轮，也不要拿半份资料下结论。"
)
_ANSWER_SYSTEM = (  # 引用答案合成系统提示词
    "你在按给定的资料片段回答问题。**只用片段里的内容**，片段里没有的就说"
    "没查到，不要补充常识、不要猜。每一句结论后面挂上它依据的片段角标，"
    "形如 [1]。角标必须真的对应下面某一段。"
)


@dataclass(frozen=True)
class Agentic:
    """执行多轮改写召回、充分性评估、重排与答案合成。"""

    hybrid: Hybrid
    answerer: Answerer
    reranker: Reranker = field(default_factory=NullReranker)
    name: str = AGENTIC
    is_llm_backed: bool = True
    is_answering: bool = True
    max_rounds: int = MAX_ROUNDS

    async def retrieve(
        self, session: AsyncSession, request: RetrievalRequest
    ) -> RetrievalResult:
        """执行多轮补检检索并合成带引用答案。Args: session, request。"""
        if (
            isinstance(self.answerer, ResponderAnswerer)
            and self.answerer.refresh is not None
        ):
            await self.answerer.refresh()
        if not self.answerer.can_answer:
            raise RetrievalUnavailable("这套部署没接对话档，agentic 策略用不了")
        pool, rounds, is_complete, stop_note = await self._gathered(
            session, request
        )
        hits, note = await self._ranked(request, pool)
        return RetrievalResult(
            hits=hits,
            strategy=self.name,
            rounds=rounds,
            is_complete=is_complete,
            answer=await self._answer(request.query, hits),
            note="；".join(one for one in (stop_note, note) if one),
        )

    async def _gathered(
        self, session: AsyncSession, request: RetrievalRequest
    ) -> tuple[list[Hit], int, bool, str]:
        """循环收集候选片段并返回轮数、完整性与终止说明。

        Args: session, request。
        """
        seen: dict[str, Hit] = {}
        tried: list[str] = []
        partial_notes: dict[str, None] = {}
        for rounds in range(1, self.max_rounds + 1):
            before = len(seen)
            found, notes = await self._round(
                session, request, tried, list(seen.values())
            )
            partial_notes.update(dict.fromkeys(notes))
            for one in found:
                seen[str(one.chunk_id)] = one
            await released(session)
            if rounds > 1 and len(seen) == before:
                return (
                    list(seen.values()),
                    rounds,
                    False,
                    "；".join((*partial_notes, _STALLED_NOTE)),
                )
            if await self._is_enough(request.query, list(seen.values())):
                return (
                    list(seen.values()),
                    rounds,
                    not partial_notes,
                    "；".join(partial_notes),
                )
        return (
            list(seen.values()),
            self.max_rounds,
            False,
            "；".join((*partial_notes, _CEILING_NOTE)),
        )

    async def _ranked(
        self, request: RetrievalRequest, pool: list[Hit]
    ) -> tuple[tuple[Hit, ...], str]:
        """对候选池执行重排并返回排序结果与说明。

        Args: request, pool。
        """
        if (
            isinstance(self.reranker, RemoteReranker)
            and self.reranker.refresh is not None
        ):
            await self.reranker.refresh()
        wanted = (
            candidate_width(request.limit)
            if self.reranker.can_rerank
            else request.limit
        )
        return await reranked(
            self.reranker, request.query, _best(pool, wanted), request.limit
        )

    async def _round(
        self,
        session: AsyncSession,
        request: RetrievalRequest,
        tried: list[str],
        found: list[Hit],
    ) -> tuple[list[Hit], list[str]]:
        """执行单轮改写与混合召回并返回结果及提示。

        Args: session, request, tried, found。
        """
        await released(session)
        queries = await self._rewritten(request.query, tried, found)
        tried.extend(queries)
        made: list[Hit] = []
        notes: list[str] = []
        for one in queries:
            got = await self.hybrid.retrieve(
                session,
                RetrievalRequest(
                    base_id=request.base_id, query=one, limit=request.limit
                ),
            )
            made.extend(got.hits)
            if not got.is_complete:
                notes.append(got.note or "本轮检索不完整")
        return made, notes

    async def _rewritten(
        self, query: str, tried: list[str], found: list[Hit]
    ) -> list[str]:
        """将问题改写为多条检索式；不可用时使用原句。

        Args: query, tried, found。
        """
        reply = await self.answerer.complete(
            _REWRITE_SYSTEM, _rewrite_prompt(query, tried, found)
        )
        rows = _parsed_queries(reply)
        return rows[:MAX_QUERIES] or [query]

    async def _is_enough(self, query: str, hits: list[Hit]) -> bool:
        """判断当前片段集合是否足以回答问题。

        Args: query, hits。
        """
        if not hits:
            return False
        reply = await self.answerer.complete(
            _GRADE_SYSTEM, _as_prompt(query, hits)
        )
        return reply.strip().lower().startswith("yes")

    async def _answer(self, query: str, hits: tuple[Hit, ...]) -> str:
        """基于给定片段生成带引用标识的答案。

        Args: query, hits。
        """
        if not hits:
            return ""
        return await self.answerer.complete(
            _ANSWER_SYSTEM, _as_prompt(query, list(hits))
        )


def _rewrite_prompt(query: str, tried: list[str], found: list[Hit]) -> str:
    """构造包含历史检索上下文的改写提示词。

    Args: query, tried, found。
    """
    if not tried:
        return query
    seen = sorted(
        {f"{one.document_title} {one.heading_path}".strip() for one in found}
    )
    return "\n".join(
        (
            query,
            "",
            f"已经试过的检索式：{'；'.join(tried)}",
            f"已经查到的资料：{'；'.join(seen) or '一条都没有'}",
            "这些还不够回答。换几条与上面不同的检索式，去找还缺的那部分。",
        )
    )


def _parsed_queries(reply: str) -> list[str]:
    """从模型回复中提取有效检索式列表。Args: reply。"""
    text = reply.strip()
    start, end = text.find("["), text.rfind("]")
    if start < 0 or end <= start:
        return []
    try:
        rows: object = json.loads(text[start : end + 1])
    except ValueError:
        return []
    if not isinstance(rows, list):
        return []
    return [
        one.strip()
        for one in cast("list[object]", rows)
        if isinstance(one, str) and one.strip()
    ]


def _as_prompt(query: str, hits: list[Hit]) -> str:
    """将问题与有序片段整理为模型输入文本。

    Args: query, hits。
    """
    parts = [f"问题：{query}", "", "资料片段："]
    for index, one in enumerate(hits, start=1):
        where = one.locator.label()
        head = f"[{index}] {one.document_title}"
        parts.append(f"{head}{f'·{where}' if where else ''}\n{one.text}")
    return "\n\n".join(parts)


def _best(hits: list[Hit], limit: int) -> tuple[Hit, ...]:
    """按相关性得分截取前若干条片段。Args: hits, limit。"""
    hits.sort(key=lambda one: one.score, reverse=True)
    return tuple(hits[:limit])

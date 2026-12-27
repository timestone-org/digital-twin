"""编排知识库检索与问答流程并转换输出结构。"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import asdict

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.errors import (
    RetrievalUnavailable,
    StrategyCannotAnswer,
)
from knowledge_server.apps.knowledge.models import KnowledgeBase
from knowledge_server.apps.knowledge.schemas import (
    AskIn,
    AskOut,
    HitOut,
    LocatorOut,
    SearchIn,
    SearchOut,
)
from knowledge_server.apps.knowledge.services import library_service
from knowledge_server.apps.knowledge.services.retrieval import (
    Hit,
    RetrievalRequest,
    RetrievalResult,
    RetrievalStrategy,
    strategy_for,
)
from knowledge_server.apps.knowledge.services.retrieval import (
    RetrievalUnavailable as StrategyUnavailable,
)

# 模型目录刷新回调类型
Refresh = Callable[[], Awaitable[object]]


def _locator_out(hit: Hit) -> LocatorOut:
    """将命中条目的位置信息转换为响应结构。

    Args: hit。
    """
    raw = asdict(hit.locator)
    return LocatorOut(
        page=raw["page"],
        page_end=raw["page_end"],
        sheet=raw["sheet"],
        row=raw["row"],
        path=list(raw["path"]),
        label=hit.locator.label(),
    )


def hit_out(hit: Hit) -> HitOut:
    """将单条检索命中转换为响应结构。

    Args: hit。
    """
    return HitOut(
        chunk_id=hit.chunk_id,
        document_id=hit.document_id,
        document_title=hit.document_title,
        text=hit.text,
        heading_path=hit.heading_path,
        locator=_locator_out(hit),
        score=hit.score,
        why=hit.why,
    )


def search_out(made: RetrievalResult) -> SearchOut:
    """将检索结果转换为响应结构。

    Args: made。
    """
    return SearchOut(
        hits=[hit_out(one) for one in made.hits],
        strategy=made.strategy,
        rounds=made.rounds,
        is_complete=made.is_complete,
        note=made.note,
    )


async def _confirm_read(
    session: AsyncSession,
    base_id: uuid.UUID,
    published: tuple[str | None, uuid.UUID | None],
) -> None:
    """校验知识库的已发布向量代次在查询期间未发生变化。

    Args: session, base_id, published。
    """
    current = (
        await session.execute(
            select(
                KnowledgeBase.embedding_space_id,
                KnowledgeBase.active_embedding_generation_id,
            ).where(KnowledgeBase.id == base_id)
        )
    ).one_or_none()
    if current is None or tuple(current) != published:
        raise RetrievalUnavailable("查询期间知识库已切换向量代次，请重新检索")


async def search_with_base(
    session: AsyncSession,
    strategies: tuple[RetrievalStrategy, ...],
    base_id: uuid.UUID,
    body: SearchIn,
    *,
    refresh: Refresh | None = None,
) -> tuple[SearchOut, str]:
    """按指定或默认策略执行知识库检索并返回结果与知识库名称。

    Args: session, strategies, base_id, body, refresh。
    """
    if refresh is not None:
        await refresh()
    base = await library_service.read_base(session, base_id)
    published = (base.embedding_space_id, base.active_embedding_generation_id)
    chosen = strategy_for(body.strategy or base.retrieval_strategy, strategies)
    try:
        made = await chosen.retrieve(
            session,
            RetrievalRequest(
                base_id=base_id,
                query=body.query,
                limit=body.limit,
                base=base,
            ),
        )
    except StrategyUnavailable as error:
        reason = error.reason or "这个库还检索不了"
        raise RetrievalUnavailable(reason) from error
    await _confirm_read(session, base_id, published)
    return (search_out(made), base.name)


async def search(
    session: AsyncSession,
    strategies: tuple[RetrievalStrategy, ...],
    base_id: uuid.UUID,
    body: SearchIn,
    *,
    refresh: Refresh | None = None,
) -> SearchOut:
    """按指定或默认策略执行知识库检索，不可用时抛出异常。

    Args: session, strategies, base_id, body, refresh。
    """
    made, _base_name = await search_with_base(
        session, strategies, base_id, body, refresh=refresh
    )
    return made


async def ask(
    session: AsyncSession,
    strategies: tuple[RetrievalStrategy, ...],
    base_id: uuid.UUID,
    body: AskIn,
    *,
    refresh: Refresh | None = None,
) -> AskOut:
    """按指定或默认策略执行问答并返回带引用的答案，不支持作答的策略会被拒绝。

    Args: session, strategies, base_id, body, refresh。
    """
    if refresh is not None:
        await refresh()
    base = await library_service.read_base(session, base_id)
    published = (base.embedding_space_id, base.active_embedding_generation_id)
    chosen = strategy_for(body.strategy or base.retrieval_strategy, strategies)
    if not chosen.is_answering:
        raise StrategyCannotAnswer(
            f"{chosen.name} 只召回不作答；要答案就用 agentic，"
            "或者直接用检索面自己看命中的原文"
        )
    try:
        made = await chosen.retrieve(
            session,
            RetrievalRequest(
                base_id=base_id,
                query=body.question,
                limit=body.limit,
                base=base,
            ),
        )
    except StrategyUnavailable as error:
        reason = error.reason or "这个库还检索不了"
        raise RetrievalUnavailable(reason) from error
    await _confirm_read(session, base_id, published)
    return AskOut(
        answer=made.answer,
        citations=[hit_out(one) for one in made.hits],
        strategy=made.strategy,
        rounds=made.rounds,
        is_complete=made.is_complete,
        note=made.note,
    )

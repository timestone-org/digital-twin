"""提供检索策略集合构建与按名称解析能力。"""

from dataclasses import dataclass, field, replace

from knowledge_server.apps.knowledge.errors import UnknownRetrievalStrategy
from knowledge_server.apps.knowledge.services.embedding import Embedder
from knowledge_server.apps.knowledge.services.indexing import IndexPair
from knowledge_server.apps.knowledge.services.llm import Answerer, NullAnswerer
from knowledge_server.apps.knowledge.services.reranking import (
    NullReranker,
    Reranker,
)
from knowledge_server.apps.knowledge.services.retrieval.agentic import (
    AGENTIC,
    Agentic,
)
from knowledge_server.apps.knowledge.services.retrieval.hybrid import (
    HYBRID,
    Hybrid,
)
from knowledge_server.apps.knowledge.services.retrieval.naive import (
    NAIVE,
    NaiveVector,
)
from knowledge_server.apps.knowledge.services.retrieval.ports import (
    RetrievalStrategy,
)


@dataclass(frozen=True)
class RetrievalDeps:
    """封装构建检索策略所需的外部依赖。"""

    indexes: IndexPair
    embedder: Embedder
    answerer: Answerer = field(default_factory=NullAnswerer)
    reranker: Reranker = field(default_factory=NullReranker)


def build_strategies(
    deps: RetrievalDeps,
) -> tuple[RetrievalStrategy, ...]:
    """按固定顺序构建当前部署支持的检索策略集合。Args: deps。"""
    plain = Hybrid(indexes=deps.indexes, embedder=deps.embedder)
    return (
        NaiveVector(indexes=deps.indexes, embedder=deps.embedder),
        replace(plain, reranker=deps.reranker),
        Agentic(hybrid=plain, answerer=deps.answerer, reranker=deps.reranker),
    )


def strategy_names(
    strategies: tuple[RetrievalStrategy, ...],
) -> tuple[str, ...]:
    """返回已装配检索策略的名称列表。Args: strategies。"""
    return tuple(one.name for one in strategies)


def strategy_for(
    name: str, strategies: tuple[RetrievalStrategy, ...]
) -> RetrievalStrategy:
    """按名称解析检索策略；为空时选用默认策略。Args: name, strategies。"""
    wanted = name or HYBRID
    for one in strategies:
        if one.name == wanted:
            return one
    raise UnknownRetrievalStrategy(
        f"这套部署没装叫 {wanted} 的检索策略。装了的有："
        f"{'、'.join(strategy_names(strategies))}"
    )


__all__ = [
    "AGENTIC",
    "HYBRID",
    "NAIVE",
    "RetrievalDeps",
    "build_strategies",
    "strategy_for",
    "strategy_names",
]

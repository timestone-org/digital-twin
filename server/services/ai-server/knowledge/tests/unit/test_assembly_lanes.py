"""验证 `strategies_of` 完整透传容器中的各能力通道。"""

from dataclasses import dataclass
from types import SimpleNamespace

from knowledge_server.apps.knowledge.services.assembly import strategies_of
from knowledge_server.apps.knowledge.services.retrieval import (
    Agentic,
    Hybrid,
    NaiveVector,
)
from knowledge_server.schema import SchemaFacts


@dataclass(frozen=True)
class _Source:
    """仅提供能力通道字段的模拟容器。"""

    settings: object
    schema: SchemaFacts
    embedder: object
    answerer: object
    reranker: object


def test_strategies_of_carries_every_lane() -> None:
    """验证 `strategies_of` 逐字段保留并装配传入的全部通道对象。"""
    source = _Source(
        settings=SimpleNamespace(
            embedding_dimensions=1024, vector_engine="pgvector"
        ),
        schema=SchemaFacts(vector_dimensions=1024),
        embedder=object(),
        answerer=object(),
        reranker=object(),
    )

    made = strategies_of(source)  # pyright: ignore[reportArgumentType]
    by_type = {type(one): one for one in made}

    naive = by_type[NaiveVector]
    hybrid = by_type[Hybrid]
    agentic = by_type[Agentic]
    assert isinstance(naive, NaiveVector)
    assert isinstance(hybrid, Hybrid)
    assert isinstance(agentic, Agentic)
    assert naive.embedder is source.embedder
    assert hybrid.embedder is source.embedder
    assert hybrid.reranker is source.reranker
    assert agentic.answerer is source.answerer
    assert agentic.reranker is source.reranker

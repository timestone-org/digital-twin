"""提供单次向量召回的基线检索策略。"""

from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.services.embedding import Embedder
from knowledge_server.apps.knowledge.services.indexing import (
    IndexPair,
)
from knowledge_server.apps.knowledge.services.retrieval.hydrate import (
    hydrated,
)
from knowledge_server.apps.knowledge.services.retrieval.ports import (
    Fused,
    RetrievalRequest,
    RetrievalResult,
)
from knowledge_server.apps.knowledge.services.retrieval.vector_search import (
    retrieve_vectors,
)

NAIVE = "naive"  # 基线向量策略名称

LANE_WIDTH = 4  # 单路召回候选倍数


@dataclass(frozen=True)
class NaiveVector:
    """执行单次向量检索并返回带出处结果。"""

    indexes: IndexPair
    embedder: Embedder
    name: str = NAIVE
    is_llm_backed: bool = False
    is_answering: bool = False

    async def retrieve(
        self, session: AsyncSession, request: RetrievalRequest
    ) -> RetrievalResult:
        """执行单次向量召回并返回前若干条结果。Args: session, request。"""
        scored = await retrieve_vectors(
            session,
            request,
            self.embedder,
            self.indexes,
            request.limit * LANE_WIDTH,
        )
        ranked = [
            Fused(chunk_id=one.chunk_id, score=one.score, reasons=(one.why,))
            for one in scored
        ]
        return RetrievalResult(
            hits=await hydrated(session, ranked, request.limit),
            strategy=self.name,
        )

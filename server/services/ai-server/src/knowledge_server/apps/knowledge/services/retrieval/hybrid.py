"""提供向量与关键词融合的默认检索策略。"""

import uuid
from dataclasses import dataclass, field

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.services.embedding import Embedder
from knowledge_server.apps.knowledge.services.indexing import (
    IndexPair,
    KeywordQuery,
)
from knowledge_server.apps.knowledge.services.released import released
from knowledge_server.apps.knowledge.services.reranking import (
    NullReranker,
    RemoteReranker,
    Reranker,
)
from knowledge_server.apps.knowledge.services.retrieval.hydrate import (
    hydrated,
)
from knowledge_server.apps.knowledge.services.retrieval.naive import (
    LANE_WIDTH,
)
from knowledge_server.apps.knowledge.services.retrieval.ports import (
    Fused,
    RetrievalRequest,
    RetrievalResult,
    RetrievalUnavailable,
    fused,
)
from knowledge_server.apps.knowledge.services.retrieval.reranked import (
    candidate_width,
    reranked,
)
from knowledge_server.apps.knowledge.services.retrieval.vector_search import (
    retrieve_vectors,
)
from lib.logging import get_logger
from llmcore.errors import ModelRejected, ModelUnavailable

_logger = get_logger("knowledge.hybrid")

HYBRID = "hybrid"  # 混合检索策略名称

NO_EMBEDDING_NOTE = "这套部署没接嵌入档，本次只走了关键词那一路"  # 缺少嵌入提示

# 嵌入失败提示
EMBEDDING_FAILED_NOTE = "嵌入端点这次没算成，本次只走了关键词那一路"


@dataclass(frozen=True)
class Hybrid:
    """结合向量与关键词召回并在可用时执行重排。"""

    indexes: IndexPair
    embedder: Embedder
    reranker: Reranker = field(default_factory=NullReranker)
    name: str = HYBRID
    is_llm_backed: bool = False
    is_answering: bool = False

    async def retrieve(
        self, session: AsyncSession, request: RetrievalRequest
    ) -> RetrievalResult:
        """执行混合召回并返回排序结果与说明。Args: session, request。"""
        if (
            isinstance(self.reranker, RemoteReranker)
            and self.reranker.refresh is not None
        ):
            await self.reranker.refresh()
        ranked, note = await self._fused(session, request)
        wanted = (
            candidate_width(request.limit)
            if self.reranker.can_rerank
            else request.limit
        )
        candidates = await hydrated(session, ranked, wanted)
        await released(session)
        hits, rerank_note = await reranked(
            self.reranker, request.query, candidates, request.limit
        )
        return RetrievalResult(
            hits=hits,
            strategy=self.name,
            is_complete=not note,
            note="；".join(one for one in (note, rerank_note) if one),
        )

    async def _fused(
        self, session: AsyncSession, request: RetrievalRequest
    ) -> tuple[list[Fused], str]:
        """汇总多路召回结果并返回融合列表与缺失说明。

        Args: session, request。
        """
        width = request.limit * LANE_WIDTH
        lanes: dict[str, list[tuple[uuid.UUID, str]]] = {}
        note = ""
        try:
            found = await retrieve_vectors(
                session, request, self.embedder, self.indexes, width
            )
            lanes["vector"] = [(one.chunk_id, one.why) for one in found]
        except RetrievalUnavailable as error:
            note = (
                NO_EMBEDDING_NOTE
                if not self.embedder.can_embed
                else error.reason + "，本次仅作关键词检索"
            )
        except (ModelUnavailable, ModelRejected) as error:
            _logger.warning(
                "knowledge_embedding_skipped",
                "嵌入未完成，本次仅作关键词检索",
                code=error.code,
            )
            note = EMBEDDING_FAILED_NOTE
        words = await self.indexes.keyword.search(
            session,
            KeywordQuery(
                base_id=request.base_id, text=request.query, limit=width
            ),
        )
        lanes["keyword"] = [(one.chunk_id, one.why) for one in words]
        return (fused(lanes), note)

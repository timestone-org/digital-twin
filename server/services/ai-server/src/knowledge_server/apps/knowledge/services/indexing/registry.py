"""统一装配知识库检索与摄取共用的向量及关键词索引。"""

from dataclasses import dataclass

from knowledge_server.apps.knowledge.services.indexing.keywords import (
    TRGM,
    TrgmKeywordIndex,
)
from knowledge_server.apps.knowledge.services.indexing.milvus import (
    MILVUS,
    MilvusVectorIndex,
)
from knowledge_server.apps.knowledge.services.indexing.pgvector import (
    PGVECTOR,
    PgVectorIndex,
)
from knowledge_server.apps.knowledge.services.indexing.ports import (
    KeywordIndex,
    VectorIndex,
)

VECTOR_INDEXES: tuple[str, ...] = (PGVECTOR, MILVUS)  # 已启用向量索引标识
KEYWORD_INDEXES: tuple[str, ...] = (TRGM,)  # 已启用关键词索引标识


@dataclass(frozen=True)
class IndexPair:
    """成对装配的向量与关键词索引。"""

    vector: VectorIndex
    keyword: KeywordIndex


def build_indexes(
    dimensions: int,
    *,
    supported_dimensions: frozenset[int] = frozenset(),
    vector_engine: str = PGVECTOR,
) -> IndexPair:
    """构造供读写两侧共用的向量与关键词索引对。

    Args: dimensions, supported_dimensions, vector_engine。
    """
    vector: VectorIndex = (
        MilvusVectorIndex()
        if vector_engine == MILVUS
        else PgVectorIndex(
            dimensions=dimensions,
            supported_dimensions=supported_dimensions,
        )
    )
    return IndexPair(
        vector=vector,
        keyword=TrgmKeywordIndex(),
    )

"""提供知识库分块向量的持久化与近邻检索能力。"""

import uuid
from dataclasses import dataclass

from sqlalchemy import or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud.session_route import (
    is_split_vector,
    vector_session_of,
)
from knowledge_server.apps.knowledge.crud.vector_format import (
    literal,
    vector_statement,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeChunk,
    KnowledgeDocument,
)
from knowledge_server.apps.knowledge.services.indexing.ports import (
    Scored,
    VectorQuery,
    VectorRows,
    ranked,
)
from knowledge_server.settings import DB_SCHEMA

PGVECTOR = "pgvector"  # 向量索引标识

VECTOR_TABLE = "kb_chunk_embeddings"  # 向量存储表名
_SPLIT_OVERFETCH_FACTOR = 4  # 分库模式向量过采样倍数
_SPLIT_OVERFETCH_FLOOR = 40  # 分库模式最小过采样条数
_SPLIT_OVERFETCH_CAP = 2000  # 分库模式最大过采样条数


class VectorDimensionMismatch(RuntimeError):
    """向量维度与目标索引定义不一致时抛出的异常。"""


# 向量覆盖写入语句
_UPSERT = text(
    f'INSERT INTO "{DB_SCHEMA}"."{VECTOR_TABLE}" '  # noqa: S608  # 仅拼接内部常量表名
    "(chunk_id, base_id, embedding, embedding_model) "
    f'VALUES (:chunk_id, :base_id, CAST(:embedding AS "{DB_SCHEMA}".vector), '
    ":embedding_model) "
    "ON CONFLICT (chunk_id) DO UPDATE SET embedding = EXCLUDED.embedding, "
    "base_id = EXCLUDED.base_id, "
    "embedding_model = EXCLUDED.embedding_model, updated_at = now()"
)

# 常规向量近邻检索语句（避免 coalesce 阻断 HNSW 索引计划）
_SEARCH = text(
    "SELECT chunk_id, "  # noqa: S608  # 仅拼接内部常量表名
    f'1 - (embedding <=> CAST(:probe AS "{DB_SCHEMA}".vector)) AS score '
    f'FROM "{DB_SCHEMA}"."{VECTOR_TABLE}" e '
    f"JOIN {DB_SCHEMA}.kb_chunks c ON c.id=e.chunk_id "
    f"JOIN {DB_SCHEMA}.kb_documents d ON d.id=c.document_id "
    "WHERE e.base_id = :base_id "
    "AND d.base_id = :base_id "
    "AND (d.source_revision_state IS NULL "
    "OR d.source_revision_state = 'current') "
    "AND embedding_model=:tag "
    f'ORDER BY embedding <=> CAST(:probe AS "{DB_SCHEMA}".vector) '
    "LIMIT :limit"
)


# 代际向量近邻检索语句（避免 coalesce 阻断 HNSW 索引计划）
_GENERATION_SEARCH = text("""
    SELECT e.chunk_id,
           1 - (e.embedding <=> CAST(:probe AS knowledge.vector)) AS score
    FROM knowledge.kb_generation_embeddings e
    JOIN knowledge.kb_chunks c ON c.id=e.chunk_id
    JOIN knowledge.kb_documents d ON d.id=c.document_id
    WHERE e.generation_id=:generation AND c.base_id=:base_id
      AND d.base_id=:base_id
      AND (d.source_revision_state IS NULL
           OR d.source_revision_state = 'current')
    ORDER BY e.embedding <=> CAST(:probe AS knowledge.vector)
    LIMIT :limit
""")


# 分库常规向量近邻检索语句（直接命中 pgvector HNSW，不传全库 chunk_id 数组）
_SPLIT_SEARCH = text(
    "SELECT chunk_id, "  # noqa: S608  # 仅拼接内部常量表名
    f'1 - (embedding <=> CAST(:probe AS "{DB_SCHEMA}".vector)) AS score '
    f'FROM "{DB_SCHEMA}"."{VECTOR_TABLE}" '
    "WHERE base_id = :base_id "
    "AND embedding_model = :tag "
    f'ORDER BY embedding <=> CAST(:probe AS "{DB_SCHEMA}".vector) '
    "LIMIT :limit"
)

# 分库代际向量近邻检索语句（直接命中 pgvector HNSW，不传全库 chunk_id 数组）
_SPLIT_GENERATION_SEARCH = text("""
    SELECT chunk_id,
           1 - (embedding <=> CAST(:probe AS knowledge.vector)) AS score
    FROM knowledge.kb_generation_embeddings
    WHERE generation_id = :generation
    ORDER BY embedding <=> CAST(:probe AS knowledge.vector)
    LIMIT :limit
""")


async def filter_current_chunks(
    session: AsyncSession,
    base_id: uuid.UUID,
    candidate_ids: list[uuid.UUID],
) -> set[uuid.UUID]:
    """在关系库内批量核对候选分块是否仍属于当前可见版本。

    Args: session, base_id, candidate_ids。
    """
    if not candidate_ids:
        return set()
    rows = await session.scalars(
        select(KnowledgeChunk.id)
        .join(
            KnowledgeDocument,
            KnowledgeDocument.id == KnowledgeChunk.document_id,
        )
        .where(
            KnowledgeChunk.base_id == base_id,
            KnowledgeChunk.id.in_(candidate_ids),
            or_(
                KnowledgeDocument.source_revision_state.is_(None),
                KnowledgeDocument.source_revision_state == "current",
            ),
        )
    )
    return set(rows.all())


_filter_current_chunks = filter_current_chunks  # 历史内部别名


@dataclass(frozen=True)
class PgVectorIndex:
    """提供分块向量的写入与近邻检索索引实现。"""

    # 默认向量维度
    dimensions: int
    supported_dimensions: frozenset[int] = frozenset()
    name: str = PGVECTOR

    async def upsert(self, session: AsyncSession, rows: VectorRows) -> None:
        """写入或覆盖一批分块向量。Args: session, rows。"""
        if not rows.rows:
            return
        target_dimensions = self._resolve_dimensions(rows.dimensions)
        target = vector_session_of(session)
        await target.execute(
            vector_statement(_UPSERT, target_dimensions),
            [
                {
                    "chunk_id": chunk_id,
                    "base_id": rows.base_id,
                    "embedding": literal(vector),
                    "embedding_model": rows.model,
                }
                for chunk_id, vector in rows.rows
            ],
        )

    async def search(
        self, session: AsyncSession, query: VectorQuery
    ) -> list[Scored]:
        """按查询向量检索最相近的分块。Args: session, query。"""
        target_dimensions = self._resolve_dimensions(len(query.vector))
        if is_split_vector(session):
            return await self._split_search(session, query, target_dimensions)
        statement = (
            _GENERATION_SEARCH if query.generation_id is not None else _SEARCH
        )
        found = await session.execute(
            vector_statement(statement, target_dimensions),
            {
                "probe": literal(query.vector),
                "base_id": query.base_id,
                "limit": query.limit,
                "tag": query.model_tag,
                "generation": query.generation_id,
            },
        )
        scored = [
            Scored(
                chunk_id=chunk_id,
                score=float(score),
                why=f"向量近邻 {float(score):.3f}",
            )
            for chunk_id, score in found.all()
        ]
        return ranked(scored, query.limit)

    async def _split_search(
        self,
        session: AsyncSession,
        query: VectorQuery,
        target_dimensions: int,
    ) -> list[Scored]:
        """分库模式下先在 pgvector HNSW 过采样，再按关系库可见性过滤。

        Args: session, query, target_dimensions。
        """
        statement = (
            _SPLIT_GENERATION_SEARCH
            if query.generation_id is not None
            else _SPLIT_SEARCH
        )
        compiled = vector_statement(statement, target_dimensions)
        vector_session = vector_session_of(session)
        probe_text = literal(query.vector)
        overfetch = min(
            max(query.limit * _SPLIT_OVERFETCH_FACTOR, _SPLIT_OVERFETCH_FLOOR),
            _SPLIT_OVERFETCH_CAP,
        )
        scored: list[Scored] = []
        for attempt in range(2):
            batch_limit = (
                overfetch
                if attempt == 0
                else min(
                    overfetch * _SPLIT_OVERFETCH_FACTOR, _SPLIT_OVERFETCH_CAP
                )
            )
            found = list(
                (
                    await vector_session.execute(
                        compiled,
                        {
                            "probe": probe_text,
                            "base_id": query.base_id,
                            "limit": batch_limit,
                            "tag": query.model_tag,
                            "generation": query.generation_id,
                        },
                    )
                ).all()
            )
            if not found:
                return []
            visible = await _filter_current_chunks(
                session, query.base_id, [chunk_id for chunk_id, _ in found]
            )
            scored = [
                Scored(
                    chunk_id=chunk_id,
                    score=float(score),
                    why=f"向量近邻 {float(score):.3f}",
                )
                for chunk_id, score in found
                if chunk_id in visible
            ]
            if len(scored) >= query.limit or len(found) < batch_limit:
                return ranked(scored, query.limit)
        return ranked(scored, query.limit)

    def _allowed_dimensions(self) -> frozenset[int]:
        """返回当前索引允许的向量维度集合。"""
        return self.supported_dimensions or frozenset({self.dimensions})

    def _resolve_dimensions(self, width: int) -> int:
        """校验并确定目标向量维度。Args: width。"""
        if width in self._allowed_dimensions():
            return width
        raise VectorDimensionMismatch(self._mismatch(width))

    def _mismatch(self, made: int) -> str:
        """生成向量维度不匹配的提示信息。Args: made。"""
        allowed = "/".join(
            str(item) for item in sorted(self._allowed_dimensions())
        )
        return (
            f"这套部署的向量列是 {allowed} 维，而此刻这一路嵌入模型"
            f"算出来的是 {made} 维。把 KNOWLEDGE_EMBEDDING_DIMENSIONS 改成"
            "模型的维数，再重建向量表并重新解析已有文档"
        )

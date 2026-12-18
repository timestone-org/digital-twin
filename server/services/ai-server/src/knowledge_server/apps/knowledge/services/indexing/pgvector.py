"""向量那一路：`vector` 列 + HNSW 索引（ADR-0045）。

⚠ 这张表**由迁移建**，不由运维脚本建：它是唯一的向量存储，没有回退档。
表与索引的形状见 `migrations/versions/*_require_pgvector.py`。

⚠ 表名与列名与那份迁移逐字一致：两处漂开的表现是「写进去了、查不出来」，
而两边都不报错。
"""

from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud.vector_format import (
    literal,
    vector_statement,
)
from knowledge_server.apps.knowledge.services.indexing.ports import (
    Scored,
    VectorQuery,
    VectorRows,
    ranked,
)
from knowledge_server.settings import DB_SCHEMA

PGVECTOR = "pgvector"

# ⚠ 与迁移里那张表逐字一致
VECTOR_TABLE = "kb_chunk_embeddings"


class VectorDimensionMismatch(RuntimeError):
    """算出来的维数与库上那一列对不上。

    ⚠ 单独一档而不是让 Postgres 抛：它回的是一条「expected N dimensions」，
    里面既没有模型名也没有那个环境变量的名字——而这件事只有一种修法，
    就是把两处对齐。
    """


_UPSERT = text(
    # 理由：拼进这段 SQL 的只有本模块与 settings 的常量（schema 名与表名），
    # 全部外部输入一律走绑定参数
    f'INSERT INTO "{DB_SCHEMA}"."{VECTOR_TABLE}" '  # noqa: S608
    "(chunk_id, base_id, embedding, embedding_model) "
    f'VALUES (:chunk_id, :base_id, CAST(:embedding AS "{DB_SCHEMA}".vector), '
    ":embedding_model) "
    # ⚠ 冲突键是主键：一个块只有一条向量，重复写要覆盖而不是追加。
    # 留两条的话检索会把同一段话召回两次
    "ON CONFLICT (chunk_id) DO UPDATE SET embedding = EXCLUDED.embedding, "
    "base_id = EXCLUDED.base_id, "
    "embedding_model = EXCLUDED.embedding_model, updated_at = now()"
)

# ⚠ `<=>` 是余弦距离（0 最近），而调用方要的是相似度（1 最近）——所以这里
# 用 `1 - 距离` 换算。忘了换算的表现是「排序整个反过来」，而两端都不报错
_SEARCH = text(
    # 理由：同上——schema 名与表名是常量，探测向量与库 id 走绑定参数
    "SELECT chunk_id, "  # noqa: S608
    f'1 - (embedding <=> CAST(:probe AS "{DB_SCHEMA}".vector)) AS score '
    f'FROM "{DB_SCHEMA}"."{VECTOR_TABLE}" e '
    f"JOIN {DB_SCHEMA}.kb_chunks c ON c.id=e.chunk_id "
    f"JOIN {DB_SCHEMA}.kb_documents d ON d.id=c.document_id "
    "WHERE e.base_id = :base_id "
    "AND coalesce(d.source_revision_state, 'current') = 'current' "
    "AND embedding_model=:tag "
    f'ORDER BY embedding <=> CAST(:probe AS "{DB_SCHEMA}".vector) '
    "LIMIT :limit"
)


_GENERATION_SEARCH = text("""
    SELECT e.chunk_id,
           1 - (e.embedding <=> CAST(:probe AS knowledge.vector)) AS score
    FROM knowledge.kb_generation_embeddings e
    JOIN knowledge.kb_chunks c ON c.id=e.chunk_id
    JOIN knowledge.kb_documents d ON d.id=c.document_id
    WHERE e.generation_id=:generation AND c.base_id=:base_id
      AND coalesce(d.source_revision_state, 'current') = 'current'
    ORDER BY e.embedding <=> CAST(:probe AS knowledge.vector)
    LIMIT :limit
""")


@dataclass(frozen=True)
class PgVectorIndex:
    """`vector` 列 + HNSW。这一层唯一的向量实现。"""

    # 库上默认向量列的维数；支持多维并存时结合 supported_dimensions 路由物理表
    dimensions: int
    supported_dimensions: frozenset[int] = frozenset()
    name: str = PGVECTOR

    async def upsert(self, session: AsyncSession, rows: VectorRows) -> None:
        """把一批向量写进去；维数对不上就当场说清楚是哪两处对不上。

        Args: session, rows。
        """
        if not rows.rows:
            return
        target_dimensions = self._resolve_dimensions(rows.dimensions)
        await session.execute(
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
        """走 HNSW 索引取最近的几条，按查询向量维数路由对应物理布局。

        Args: session, query。
        """
        target_dimensions = self._resolve_dimensions(len(query.vector))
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

    def _allowed_dimensions(self) -> frozenset[int]:
        return self.supported_dimensions or frozenset({self.dimensions})

    def _resolve_dimensions(self, width: int) -> int:
        """校验向量维数并确定目标物理表布局。Args: width。"""
        if width in self._allowed_dimensions():
            return width
        raise VectorDimensionMismatch(self._mismatch(width))

    def _mismatch(self, made: int) -> str:
        """两处维数对不上时说的那句话。

        Args: made（这一路模型算出来的维数）。
        """
        allowed = "/".join(
            str(item) for item in sorted(self._allowed_dimensions())
        )
        return (
            f"这套部署的向量列是 {allowed} 维，而此刻这一路嵌入模型"
            f"算出来的是 {made} 维。把 KNOWLEDGE_EMBEDDING_DIMENSIONS 改成"
            "模型的维数，再重建向量表并重新解析已有文档"
        )

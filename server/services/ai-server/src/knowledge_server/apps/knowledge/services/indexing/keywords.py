"""用 pg_trgm GIN 索引检索原文字串和相似分块，见 ADR-0045。"""

from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.services.indexing.ports import (
    KeywordQuery,
    Scored,
    ranked,
)
from knowledge_server.settings import DB_SCHEMA

TRGM = "trgm"

# 短词在长段落中的整体相似度可能低于 % 阈值，ILIKE 同样可用 gin_trgm_ops。
_TRGM_SEARCH = text(
    "SELECT c.id, CASE WHEN c.text ILIKE :literal ESCAPE '!' "  # noqa: S608
    "THEN 1.0 ELSE similarity(c.text, :q) END AS score "
    f"FROM {DB_SCHEMA}.kb_chunks c "
    f"JOIN {DB_SCHEMA}.kb_documents d ON d.id=c.document_id "
    "WHERE c.base_id = :base_id "
    "AND coalesce(d.source_revision_state, 'current') = 'current' "
    "AND (c.text % :q OR c.text ILIKE :literal ESCAPE '!') "
    "ORDER BY score DESC, similarity(c.text, :q) DESC, c.id LIMIT :limit"
)


def _literal_pattern(query: str) -> str:
    """按字面匹配编码中的通配符和转义符。Args: query。"""
    escaped = query.replace("!", "!!").replace("%", "!%").replace("_", "!_")
    return f"%{escaped}%"


@dataclass(frozen=True)
class TrgmKeywordIndex:
    """trigram 相似度。中文英文都认。"""

    name: str = TRGM

    async def search(
        self, session: AsyncSession, query: KeywordQuery
    ) -> list[Scored]:
        """按 trigram 相似度取前几条。

        Args: session, query。
        """
        needle = query.text.strip()
        if not needle:
            return []
        found = await session.execute(
            _TRGM_SEARCH,
            {
                "q": needle,
                "literal": _literal_pattern(needle),
                "base_id": query.base_id,
                "limit": query.limit,
            },
        )
        scored = [
            Scored(
                chunk_id=chunk_id,
                score=float(score),
                why=f"字面相似 {float(score):.3f}",
            )
            for chunk_id, score in found.all()
        ]
        return ranked(scored, query.limit)

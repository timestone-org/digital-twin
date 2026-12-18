"""用 pg_trgm GIN 索引与多词分词检索原文分块，见 ADR-0045。"""

import re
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
MIN_MULTI_TOKENS = 2
MAX_QUERY_TOKENS = 8
_TOKEN_SPLIT = re.compile(r"[\s,，、;；：:/|]+")
# ⚠ 中文提问常把年月直接粘在指标前（如「2026年5月综合能耗」），在边界拆开后
# 标题里的年月与正文里的指标即可分别命中，且不误伤英文编码或普通词组。
_DATE_TOKEN = re.compile(r"(\d{2,4}年(?:\d{1,2}月)?|\d{1,2}月)")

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

# ⚠ 多词空格查询在长段落上的整体 similarity 常低于 0.3 且整串 ILIKE 归零；
# 按词拆分并联合标题/路径匹配，但要求正文至少命中一词以防仅凭标题召回无关块。
_MULTI_TOKEN_SEARCH = text(
    "WITH base_chunks AS ("  # noqa: S608
    " SELECT c.id, c.text, lower(c.text) AS lower_text,"
    " lower(d.title || E'\\n' || c.heading_path || E'\\n' || c.text)"
    " AS lower_all"
    f" FROM {DB_SCHEMA}.kb_chunks c"
    f" JOIN {DB_SCHEMA}.kb_documents d ON d.id = c.document_id"
    " WHERE c.base_id = :base_id"
    " AND coalesce(d.source_revision_state, 'current') = 'current'"
    "), scored AS ("
    " SELECT id, (text ILIKE :literal ESCAPE '!') AS exact_hit,"
    " (text % :q) AS trgm_hit, similarity(text, :q) AS sim,"
    " word_similarity(:q, text) AS wsim,"
    " (SELECT count(*) FROM unnest(CAST(:tokens AS text[])) AS tok"
    "  WHERE strpos(lower_all, tok) > 0"
    "  OR (char_length(tok) >= 5"
    "      AND word_similarity(tok, lower_all) >= 0.42)) AS hit_all,"
    " (SELECT count(*) FROM unnest(CAST(:tokens AS text[])) AS tok"
    "  WHERE strpos(lower_text, tok) > 0"
    "  OR (char_length(tok) >= 5"
    "      AND word_similarity(tok, lower_text) >= 0.42)) AS hit_text,"
    " cardinality(CAST(:tokens AS text[])) AS total_tokens"
    " FROM base_chunks"
    ") "
    "SELECT id, CASE"
    " WHEN exact_hit THEN 1.0"
    " WHEN hit_all = total_tokens THEN 0.90 + 0.09 * wsim"
    " WHEN hit_all >= GREATEST(2, (total_tokens + 1) / 2)"
    " THEN 0.45 + 0.40 * (hit_all::float / total_tokens) + 0.05 * wsim"
    " ELSE sim END AS score "
    "FROM scored "
    "WHERE exact_hit OR trgm_hit"
    " OR (hit_text >= 1 AND hit_all >= GREATEST(2, (total_tokens + 1) / 2)) "
    "ORDER BY score DESC, wsim DESC, id LIMIT :limit"
)


def _literal_pattern(query: str) -> str:
    """按字面匹配编码中的通配符和转义符。Args: query。"""
    escaped = query.replace("!", "!!").replace("%", "!%").replace("_", "!_")
    return f"%{escaped}%"


def query_tokens(query: str) -> list[str]:
    """拆分并去重多词关键词，分离粘连年月并保留编号符号。Args: query。"""
    tokens: list[str] = []
    for raw_part in _TOKEN_SPLIT.split(query.strip().lower()):
        if not raw_part:
            continue
        for part in _DATE_TOKEN.split(raw_part):
            if part and part not in tokens:
                tokens.append(part)
                if len(tokens) >= MAX_QUERY_TOKENS:
                    return tokens
    return tokens


@dataclass(frozen=True)
class TrgmKeywordIndex:
    """trigram 与多词词法召回。中文英文都认。"""

    name: str = TRGM

    async def search(
        self, session: AsyncSession, query: KeywordQuery
    ) -> list[Scored]:
        """按字面、多词覆盖与 trigram 相似度取前几条。

        Args: session, query。
        """
        needle = query.text.strip()
        if not needle:
            return []
        tokens = query_tokens(needle)
        params: dict[str, object] = {
            "q": needle,
            "literal": _literal_pattern(needle),
            "base_id": query.base_id,
            "limit": query.limit,
        }
        if len(tokens) >= MIN_MULTI_TOKENS:
            statement = _MULTI_TOKEN_SEARCH
            params["tokens"] = tokens
        else:
            statement = _TRGM_SEARCH
        found = await session.execute(statement, params)
        scored = [
            Scored(
                chunk_id=chunk_id,
                score=float(score),
                why=f"字面相似 {float(score):.3f}",
            )
            for chunk_id, score in found.all()
        ]
        return ranked(scored, query.limit)

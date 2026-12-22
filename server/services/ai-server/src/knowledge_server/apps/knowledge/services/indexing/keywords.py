"""提供知识库原文分块的关键词召回能力。"""

import asyncio
import re
import uuid
from dataclasses import dataclass

from sqlalchemy import func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import ColumnElement

from knowledge_server.apps.knowledge.models import (
    KnowledgeChunk,
    KnowledgeDocument,
)
from knowledge_server.apps.knowledge.services.indexing.ports import (
    KeywordQuery,
    Scored,
    ranked,
)
from knowledge_server.settings import DB_SCHEMA
from lib.db import dialect_name_of

TRGM = "trgm"  # 关键词索引标识
MIN_MULTI_TOKENS = 2  # 多词检索最小词数
MAX_QUERY_TOKENS = 8  # 单次查询最大词数
_TOKEN_SPLIT = re.compile(r"[\s,，、;；：:/|]+")  # 查询分词正则
# 年月边界拆分正则
_DATE_TOKEN = re.compile(r"(\d{2,4}年(?:\d{1,2}月)?|\d{1,2}月)")
_PORTABLE_SQL_CANDIDATE_FLOOR = 200  # 非 PG SQL 预过滤最小候选量
_PORTABLE_SQL_CANDIDATE_FACTOR = 10  # 非 PG SQL 预过滤候选放大倍数
_PORTABLE_FALLBACK_CAP = 2000  # 非 PG 模糊容错回退最大扫描行数
_THREAD_OFFLOAD_THRESHOLD = 100  # 卸载至线程池打分的候选阈值

# 单词字面与相似度检索语句（避免 coalesce 阻断索引与基数估计）
_TRGM_SEARCH = text(
    "SELECT c.id, CASE WHEN c.text ILIKE :literal ESCAPE '!' "  # noqa: S608  # 仅拼接内部常量表名
    "THEN 1.0 ELSE similarity(c.text, :q) END AS score "
    f"FROM {DB_SCHEMA}.kb_chunks c "
    f"JOIN {DB_SCHEMA}.kb_documents d ON d.id=c.document_id "
    "WHERE c.base_id = :base_id "
    "AND d.base_id = :base_id "
    "AND (d.source_revision_state IS NULL "
    "OR d.source_revision_state = 'current') "
    "AND (c.text % :q OR c.text ILIKE :literal ESCAPE '!') "
    "ORDER BY score DESC, similarity(c.text, :q) DESC, c.id LIMIT :limit"
)

# 多词检索 GIN 预过滤快速路径（命中三元组索引后精确打分）
_MULTI_TOKEN_FAST_SEARCH = text(
    "WITH base_chunks AS ("  # noqa: S608  # 仅拼接内部常量表名
    " SELECT c.id, c.text, lower(c.text) AS lower_text,"
    " lower(d.title || E'\\n' || c.heading_path || E'\\n' || c.text)"
    " AS lower_all"
    f" FROM {DB_SCHEMA}.kb_chunks c"
    f" JOIN {DB_SCHEMA}.kb_documents d ON d.id = c.document_id"
    " WHERE c.base_id = :base_id"
    " AND d.base_id = :base_id"
    " AND (d.source_revision_state IS NULL"
    "      OR d.source_revision_state = 'current')"
    " AND (c.text % :q OR c.text ILIKE :literal ESCAPE '!'"
    "      OR c.text ILIKE ANY(CAST(:token_patterns AS text[])))"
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

# 多词覆盖与相似度检索语句（避免 coalesce 失真基数估计）
_MULTI_TOKEN_SEARCH = text(
    "WITH base_chunks AS ("  # noqa: S608  # 仅拼接内部常量表名
    " SELECT c.id, c.text, lower(c.text) AS lower_text,"
    " lower(d.title || E'\\n' || c.heading_path || E'\\n' || c.text)"
    " AS lower_all"
    f" FROM {DB_SCHEMA}.kb_chunks c"
    f" JOIN {DB_SCHEMA}.kb_documents d ON d.id = c.document_id"
    " WHERE c.base_id = :base_id"
    " AND d.base_id = :base_id"
    " AND (d.source_revision_state IS NULL"
    "      OR d.source_revision_state = 'current')"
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
    """将查询文本转为字面通配匹配模式。Args: query。"""
    escaped = query.replace("!", "!!").replace("%", "!%").replace("_", "!_")
    return f"%{escaped}%"


def _pg_backslash_literal_pattern(query: str) -> str:
    """将查询词转为 PostgreSQL 默认反斜杠转义通配模式（供 ILIKE ANY 使用）。

    Args: query。
    """
    escaped = (
        query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    )
    return f"%{escaped}%"


def query_tokens(query: str) -> list[str]:
    """拆分并去重查询文本中的检索词。Args: query。"""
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


_TRGM_MIN_SCORE = 0.3  # 非 PostgreSQL 方言下三元组相似召回门槛
_WORD_SIM_TOKEN_MIN = 5  # 多词近似匹配最小词长
_WORD_SIM_THRESHOLD = 0.42  # 多词近似匹配最低相似度


def _trigrams(value: str) -> frozenset[str]:
    """按 pg_trgm 口径提取文本的三字符子串集合。Args: value。"""
    cleaned = re.sub(r"\s+", " ", value.strip().lower())
    if not cleaned:
        return frozenset()
    padded = f"  {cleaned} "
    return frozenset(
        padded[index : index + 3] for index in range(len(padded) - 2)
    )


def _jaccard(left: frozenset[str], right: frozenset[str]) -> float:
    """计算两组预计算三元组的 Jaccard 相似度。Args: left, right。"""
    if not left or not right:
        return 0.0
    inter = len(left & right)
    union = len(left) + len(right) - inter
    return inter / union if union else 0.0


def _coverage(needle: frozenset[str], haystack: frozenset[str]) -> float:
    """计算查询词三元组在目标三元组集合中的覆盖率。Args: needle, haystack。"""
    if not needle:
        return 0.0
    return len(needle & haystack) / len(needle)


def _token_hits_precomputed(
    token_specs: list[tuple[str, frozenset[str]]],
    haystack: str,
    haystack_trgms: frozenset[str],
) -> int:
    """利用预计算三元组集合统计命中的查询词数。

    Args: token_specs, haystack, haystack_trgms。
    """
    return sum(
        1
        for token, tok_trgms in token_specs
        if token in haystack
        or (
            tok_trgms
            and _coverage(tok_trgms, haystack_trgms) >= _WORD_SIM_THRESHOLD
        )
    )


def _portable_score(
    *,
    needle_lower: str,
    needle_trgms: frozenset[str],
    token_specs: list[tuple[str, frozenset[str]]],
    body: str,
    heading: str,
    title: str,
) -> tuple[float, float] | None:
    """在非 PostgreSQL 方言下复用预计算三元组计算单块得分。

    Args: needle_lower, needle_trgms, token_specs, body, heading, title。
    """
    lower_text = body.lower()
    exact_hit = needle_lower in lower_text
    text_trgms = _trigrams(lower_text)
    sim = _jaccard(text_trgms, needle_trgms)
    if len(token_specs) < MIN_MULTI_TOKENS:
        if exact_hit:
            return 1.0, sim
        return (sim, sim) if sim >= _TRGM_MIN_SCORE else None
    lower_all = f"{title}\n{heading}\n{body}".lower()
    all_trgms = text_trgms | _trigrams(f"{title}\n{heading}")
    word_sim = _coverage(needle_trgms, text_trgms)
    hit_all = _token_hits_precomputed(token_specs, lower_all, all_trgms)
    hit_text = _token_hits_precomputed(token_specs, lower_text, text_trgms)
    total = len(token_specs)
    min_hits = max(2, (total + 1) // 2)
    is_trgm_hit = sim >= _TRGM_MIN_SCORE
    if not (
        exact_hit or is_trgm_hit or (hit_text >= 1 and hit_all >= min_hits)
    ):
        return None
    if exact_hit:
        score = 1.0
    elif hit_all == total:
        score = 0.90 + 0.09 * word_sim
    elif hit_all >= min_hits:
        score = 0.45 + 0.40 * (hit_all / total) + 0.05 * word_sim
    else:
        score = sim
    return score, word_sim


def _rank_portable_rows(
    rows: list[tuple[uuid.UUID, str | None, str | None, str | None]],
    *,
    needle_lower: str,
    tokens: list[str],
    limit: int,
) -> list[Scored]:
    """对候选行执行单次预计算三元组打分并取前 limit 条。

    Args: rows, needle_lower, tokens, limit。
    """
    needle_trgms = _trigrams(needle_lower)
    token_specs: list[tuple[str, frozenset[str]]] = [
        (
            token,
            (
                _trigrams(token)
                if len(token) >= _WORD_SIM_TOKEN_MIN
                else frozenset[str]()
            ),
        )
        for token in tokens
    ]
    hits: list[tuple[float, float, Scored]] = []
    for chunk_id, body, heading, title in rows:
        outcome = _portable_score(
            needle_lower=needle_lower,
            needle_trgms=needle_trgms,
            token_specs=token_specs,
            body=body or "",
            heading=heading or "",
            title=title or "",
        )
        if outcome is None:
            continue
        score, tie = outcome
        hits.append(
            (
                score,
                tie,
                Scored(
                    chunk_id=chunk_id,
                    score=score,
                    why=f"字面相似 {score:.3f}",
                ),
            )
        )
    hits.sort(key=lambda item: (-item[0], -item[1], str(item[2].chunk_id)))
    return ranked([item[2] for item in hits[:limit]], limit)


def _portable_candidate_filters(
    needle_lower: str, tokens: list[str]
) -> list[ColumnElement[bool]]:
    """构造非 PG SQL 预过滤的字面与分词通配条件列表。

    Args: needle_lower, tokens。
    """
    patterns = {_literal_pattern(needle_lower)}
    for token in tokens:
        if len(token) >= MIN_MULTI_TOKENS:
            patterns.add(_literal_pattern(token))
    predicates: list[ColumnElement[bool]] = []
    for pattern in patterns:
        predicates.append(
            func.lower(KnowledgeChunk.text).like(pattern, escape="!")
        )
        predicates.append(
            func.lower(KnowledgeChunk.heading_path).like(pattern, escape="!")
        )
        predicates.append(
            func.lower(KnowledgeDocument.title).like(pattern, escape="!")
        )
    return predicates


@dataclass(frozen=True)
class TrgmKeywordIndex:
    """提供知识库原文分块的关键词索引实现。"""

    name: str = TRGM

    async def search(
        self, session: AsyncSession, query: KeywordQuery
    ) -> list[Scored]:
        """按字面、多词覆盖与相似度检索分块。Args: session, query。"""
        needle = query.text.strip()
        if not needle:
            return []
        tokens = query_tokens(needle)
        if dialect_name_of(session) != "postgresql":
            return await self._portable_search(session, query, needle, tokens)
        params: dict[str, object] = {
            "q": needle,
            "literal": _literal_pattern(needle),
            "base_id": query.base_id,
            "limit": query.limit,
        }
        if len(tokens) >= MIN_MULTI_TOKENS:
            params["tokens"] = tokens
            fast_params = {
                **params,
                "token_patterns": [
                    _pg_backslash_literal_pattern(tok) for tok in tokens
                ],
            }
            fast_rows = (
                await session.execute(_MULTI_TOKEN_FAST_SEARCH, fast_params)
            ).all()
            if len(fast_rows) >= query.limit or not any(
                len(tok) >= _WORD_SIM_TOKEN_MIN for tok in tokens
            ):
                scored = [
                    Scored(
                        chunk_id=chunk_id,
                        score=float(score),
                        why=f"字面相似 {float(score):.3f}",
                    )
                    for chunk_id, score in fast_rows
                ]
                return ranked(scored, query.limit)
            statement = _MULTI_TOKEN_SEARCH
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

    async def _portable_search(
        self,
        session: AsyncSession,
        query: KeywordQuery,
        needle: str,
        tokens: list[str],
    ) -> list[Scored]:
        """在非 PostgreSQL 关系库上先做有界 SQL 预过滤，再预计算三元组重排。

        Args: session, query, needle, tokens。
        """
        needle_lower = needle.lower()
        base_stmt = (
            select(
                KnowledgeChunk.id,
                KnowledgeChunk.text,
                KnowledgeChunk.heading_path,
                KnowledgeDocument.title,
            )
            .join(
                KnowledgeDocument,
                KnowledgeDocument.id == KnowledgeChunk.document_id,
            )
            .where(
                KnowledgeChunk.base_id == query.base_id,
                KnowledgeDocument.base_id == query.base_id,
                or_(
                    KnowledgeDocument.source_revision_state.is_(None),
                    KnowledgeDocument.source_revision_state == "current",
                ),
            )
        )
        candidate_cap = max(
            _PORTABLE_SQL_CANDIDATE_FLOOR,
            query.limit * _PORTABLE_SQL_CANDIDATE_FACTOR,
        )
        filters = _portable_candidate_filters(needle_lower, tokens)
        rows = [
            (row[0], row[1], row[2], row[3])
            for row in (
                await session.execute(
                    base_stmt.where(or_(*filters)).limit(candidate_cap)
                )
            ).all()
        ]
        if len(rows) < query.limit:
            seen = {row[0] for row in rows}
            fallback = (
                await session.execute(base_stmt.limit(_PORTABLE_FALLBACK_CAP))
            ).all()
            rows.extend(
                (row[0], row[1], row[2], row[3])
                for row in fallback
                if row[0] not in seen
            )
        if len(rows) > _THREAD_OFFLOAD_THRESHOLD:
            return await asyncio.to_thread(
                _rank_portable_rows,
                rows,
                needle_lower=needle_lower,
                tokens=tokens,
                limit=query.limit,
            )
        return _rank_portable_rows(
            rows,
            needle_lower=needle_lower,
            tokens=tokens,
            limit=query.limit,
        )

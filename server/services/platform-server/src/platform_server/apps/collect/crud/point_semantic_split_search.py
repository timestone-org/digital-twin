"""提供跨关系库与独立向量库的采集点位词法与语义混合召回实现。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from typing import Any

from sqlalchemy import case, func, or_, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import ColumnElement

from lib.db import dialect_name_of
from lib.db.like import LIKE_ESCAPE, escape_like
from platform_server.apps.collect.crud.point_semantic_split import (
    CatalogPoint,
    load_catalog,
    to_catalog_point,
)
from platform_server.apps.collect.models import (
    CollectPoint,
    CollectPointEmbedding,
    CollectSource,
)

_RRF_CONSTANT = 60  # 倒数排名融合平滑常数
_FULL_LEXICAL_WEIGHT = 2.5  # 完整词法命中通道权重
_PARTIAL_WEIGHT = 1.0  # 部分词法或语义通道权重
_MIN_DOT_SIMILARITY = 0.58  # 语义召回最低点积相似度
_DEFAULT_CANDIDATES = 40  # 单路召回默认候选上限
_TWO_TOKENS = 2  # 两词查询全命中阈值
_LEXICAL_SQL_CAP = 200  # 关系库词法预过滤最大候选行数
_LEXICAL_CAP_FACTOR = 4  # 词法预过滤相对候选上限倍率
_MAX_PGVECTOR_DIMS = 16000  # pgvector 原生点积最大维度

# pgvector C 级向量内积检索语句（零浮点数组回传 Python）
_PG_VECTOR_DOT_SQL = text("""
    WITH scoped AS (
        SELECT point_id, content_hash,
               -(CAST(embedding AS knowledge.vector)
                 <#> CAST(
                     CAST(:probe AS double precision[]) AS knowledge.vector
                 )) AS similarity
        FROM platform.collect_point_embeddings
        WHERE model_signature = :signature
          AND embedding IS NOT NULL
          AND cardinality(embedding) = :probe_len
          AND (
              CAST(:has_scope AS boolean) = FALSE
              OR point_id = ANY(CAST(:scoped_ids AS uuid[]))
          )
    )
    SELECT point_id, content_hash, similarity
    FROM scoped
    WHERE similarity >= :min_similarity
    ORDER BY similarity DESC, point_id ASC
    LIMIT :candidates
""")

# PostgreSQL 纯数组内积兜底检索语句（无 pgvector 扩展时使用）
_PG_ARRAY_DOT_SQL = text("""
    WITH scoped AS (
        SELECT point_id, content_hash,
               (SELECT sum(a * b)
                FROM unnest(embedding, CAST(:probe AS double precision[]))
                  AS pairs(a, b)) AS similarity
        FROM platform.collect_point_embeddings
        WHERE model_signature = :signature
          AND embedding IS NOT NULL
          AND cardinality(embedding) = :probe_len
          AND (
              CAST(:has_scope AS boolean) = FALSE
              OR point_id = ANY(CAST(:scoped_ids AS uuid[]))
          )
    )
    SELECT point_id, content_hash, similarity
    FROM scoped
    WHERE similarity >= :min_similarity
    ORDER BY similarity DESC, point_id ASC
    LIMIT :candidates
""")


def _lexical_sql_predicates(
    query_lower: str, compact_query: str, tokens: Sequence[str]
) -> list[ColumnElement[bool]]:
    """构造关系库词法预过滤条件列表。

    Args: query_lower, compact_query, tokens。
    """
    terms = {query_lower}
    if compact_query:
        terms.add(compact_query)
    for token in tokens:
        if token:
            terms.add(token)
    predicates: list[ColumnElement[bool]] = [
        func.lower(CollectPoint.code) == query_lower
    ]
    for term in terms:
        pattern = f"%{escape_like(term, escape=LIKE_ESCAPE)}%"
        predicates.append(
            func.lower(CollectPoint.code).like(pattern, escape=LIKE_ESCAPE)
        )
        predicates.append(
            func.lower(CollectPoint.name).like(pattern, escape=LIKE_ESCAPE)
        )
        predicates.append(
            func.lower(func.coalesce(CollectPoint.description, "")).like(
                pattern, escape=LIKE_ESCAPE
            )
        )
        predicates.append(
            func.lower(CollectSource.name).like(pattern, escape=LIKE_ESCAPE)
        )
        predicates.append(
            func.lower(func.coalesce(CollectSource.description, "")).like(
                pattern, escape=LIKE_ESCAPE
            )
        )
        predicates.append(
            func.lower(func.coalesce(CollectPoint.unit, "")).like(
                pattern, escape=LIKE_ESCAPE
            )
        )
    return predicates


async def load_lexical_candidates(
    session: AsyncSession,
    *,
    source_id: uuid.UUID | None,
    query_lower: str,
    compact_query: str,
    tokens: Sequence[str],
    cap: int,
) -> list[CatalogPoint]:
    """在关系库内执行有界词法预过滤，避免加载全量点位表。

    Args: session, source_id, query_lower, compact_query, tokens, cap。
    """
    stmt = (
        select(CollectPoint, CollectSource)
        .join(CollectSource, CollectSource.id == CollectPoint.source_id)
        .where(
            or_(*_lexical_sql_predicates(query_lower, compact_query, tokens))
        )
        .order_by(
            case((func.lower(CollectPoint.code) == query_lower, 0), else_=1),
            func.char_length(CollectPoint.name).asc(),
            CollectPoint.id.asc(),
        )
        .limit(cap)
    )
    if source_id is not None:
        stmt = stmt.where(CollectPoint.source_id == source_id)
    rows = (await session.execute(stmt)).all()
    return [to_catalog_point(point, source) for point, source in rows]


def lexical_rank(
    catalog: Sequence[CatalogPoint],
    *,
    query_lower: str,
    compact_query: str,
    tokens: Sequence[str],
    candidates: int,
) -> list[tuple[uuid.UUID, int, bool]]:
    """按精确、短语与多词命中规则计算词法通道排名。

    Args: catalog, query_lower, compact_query, tokens, candidates。
    """
    total_tokens = len(tokens)
    min_hits = (
        total_tokens
        if total_tokens <= _TWO_TOKENS
        else max(_TWO_TOKENS, (total_tokens + 1) // _TWO_TOKENS)
    )
    matched: list[tuple[bool, bool, int, int, uuid.UUID, bool]] = []
    for item in catalog:
        lower_content = item.content.lower()
        is_exact = item.code.lower() == query_lower
        is_phrase = query_lower in lower_content or (
            bool(compact_query) and compact_query in lower_content
        )
        if total_tokens > 1:
            hit_tokens = sum(1 for token in tokens if token in lower_content)
        else:
            hit_tokens = 1 if query_lower in lower_content else 0
        if not (
            is_exact
            or is_phrase
            or (total_tokens > 0 and hit_tokens >= min_hits)
        ):
            continue
        is_full = (
            is_exact
            or is_phrase
            or (total_tokens > 0 and hit_tokens == total_tokens)
        )
        matched.append(
            (
                not is_exact,
                not is_phrase,
                -hit_tokens,
                len(item.name),
                item.point_id,
                is_full,
            )
        )
    matched.sort(key=lambda row: (row[0], row[1], row[2], row[3], row[4]))
    return [
        (row[4], rank, row[5])
        for rank, row in enumerate(matched[:candidates], start=1)
    ]


async def _semantic_rank_sql(
    vector_session: AsyncSession,
    *,
    signature: str,
    probe: Sequence[float] | None,
    scoped_ids: Sequence[uuid.UUID] | None,
    candidates: int,
) -> list[tuple[uuid.UUID, str]]:
    """在独立向量库 SQL 侧完成点积打分与 Top-K 截断（零向量体回传）。

    Args: vector_session, signature, probe, scoped_ids, candidates。
    """
    if probe is None or not probe:
        return []
    probe_values = [float(value) for value in probe]
    params: dict[str, Any] = {
        "signature": signature,
        "probe": probe_values,
        "probe_len": len(probe_values),
        "has_scope": scoped_ids is not None,
        "scoped_ids": list(scoped_ids) if scoped_ids is not None else [],
        "min_similarity": _MIN_DOT_SIMILARITY,
        "candidates": candidates,
    }
    if (
        dialect_name_of(vector_session) == "postgresql"
        and len(probe_values) <= _MAX_PGVECTOR_DIMS
    ):
        try:
            async with vector_session.begin_nested():
                rows = (
                    await vector_session.execute(_PG_VECTOR_DOT_SQL, params)
                ).all()
            return [(row[0], str(row[1])) for row in rows]
        except DBAPIError:
            pass
    if dialect_name_of(vector_session) == "postgresql":
        rows = (await vector_session.execute(_PG_ARRAY_DOT_SQL, params)).all()
        return [(row[0], str(row[1])) for row in rows]
    return []


async def _estimate_pending_count(
    session: AsyncSession,
    vector_session: AsyncSession,
    *,
    source_id: uuid.UUID | None,
    signature: str,
    scoped_ids: Sequence[uuid.UUID] | None,
) -> int:
    """以两次轻量 COUNT 估算待建向量点位数（零全表与向量体传输）。

    Args: session, vector_session, source_id, signature, scoped_ids。
    """
    total_stmt = select(func.count()).select_from(CollectPoint)
    if source_id is not None:
        total_stmt = total_stmt.where(CollectPoint.source_id == source_id)
    total_points = int(await session.scalar(total_stmt) or 0)
    if total_points == 0:
        return 0
    if dialect_name_of(vector_session) == "postgresql":
        indexed = int(
            await vector_session.scalar(
                text(
                    "SELECT count(*) FROM platform.collect_point_embeddings "
                    "WHERE model_signature = :sig AND embedding IS NOT NULL "
                    "AND (CAST(:has_scope AS boolean) = FALSE "
                    "OR point_id = ANY(CAST(:scoped_ids AS uuid[])))"
                ),
                {
                    "sig": signature,
                    "has_scope": scoped_ids is not None,
                    "scoped_ids": (
                        list(scoped_ids) if scoped_ids is not None else []
                    ),
                },
            )
            or 0
        )
    else:
        indexed_stmt = (
            select(func.count())
            .select_from(CollectPointEmbedding)
            .where(
                CollectPointEmbedding.model_signature == signature,
                CollectPointEmbedding.embedding.is_not(None),
            )
        )
        if scoped_ids is not None:
            indexed_stmt = indexed_stmt.where(
                CollectPointEmbedding.point_id.in_(list(scoped_ids))
            )
        indexed = int(await vector_session.scalar(indexed_stmt) or 0)
    return max(0, total_points - indexed)


async def _resolve_semantic_hits(
    session: AsyncSession,
    vector_session: AsyncSession,
    by_id: dict[uuid.UUID, CatalogPoint],
    *,
    parameters: dict[str, Any],
    scoped_ids: Sequence[uuid.UUID] | None,
    candidates: int,
) -> list[tuple[uuid.UUID, int]]:
    """召回独立向量库候选并按当前点位内容哈希过滤过期向量。

    Args: session, vector_session, by_id, parameters, scoped_ids, candidates。
    """
    source_id: uuid.UUID | None = parameters["source_id"]
    signature: str = parameters["signature"]
    probe: Sequence[float] | None = parameters["probe"]
    semantic_raw = await _semantic_rank_sql(
        vector_session,
        signature=signature,
        probe=probe,
        scoped_ids=scoped_ids,
        candidates=candidates,
    )
    missing_ids = [
        point_id for point_id, _ in semantic_raw if point_id not in by_id
    ]
    if missing_ids:
        for item in await load_catalog(
            session, source_id=source_id, point_ids=missing_ids
        ):
            by_id[item.point_id] = item
    semantic: list[tuple[uuid.UUID, int]] = []
    for point_id, content_hash in semantic_raw:
        item = by_id.get(point_id)
        if item is not None and item.content_hash == content_hash:
            semantic.append((point_id, len(semantic) + 1))
    return semantic


async def _scoped_point_ids(
    session: AsyncSession, source_id: uuid.UUID | None
) -> list[uuid.UUID] | None:
    """在指定数据源过滤时加载该源下全部点位标识列表。

    Args: session, source_id。
    """
    if source_id is None:
        return None
    return list(
        (
            await session.scalars(
                select(CollectPoint.id).where(
                    CollectPoint.source_id == source_id
                )
            )
        ).all()
    )


async def run_lexical_lane(
    session: AsyncSession,
    *,
    source_id: uuid.UUID | None,
    query_lower: str,
    compact_query: str,
    tokens: Sequence[str],
    candidates: int,
) -> tuple[dict[uuid.UUID, CatalogPoint], list[tuple[uuid.UUID, int, bool]]]:
    """执行关系库词法预过滤与词法通道排名。

    Args: session, source_id, query_lower, compact_query, tokens, candidates。
    """
    lexical_catalog = await load_lexical_candidates(
        session,
        source_id=source_id,
        query_lower=query_lower,
        compact_query=compact_query,
        tokens=tokens,
        cap=max(_LEXICAL_SQL_CAP, candidates * _LEXICAL_CAP_FACTOR),
    )
    by_id = {item.point_id: item for item in lexical_catalog}
    lexical = lexical_rank(
        lexical_catalog,
        query_lower=query_lower,
        compact_query=compact_query,
        tokens=tokens,
        candidates=candidates,
    )
    return by_id, lexical


def format_lexical_only(
    by_id: Mapping[uuid.UUID, CatalogPoint],
    *,
    lexical: Sequence[tuple[uuid.UUID, int, bool]],
    query_lower: str,
    limit: int,
) -> tuple[list[dict[str, object]], int]:
    """将纯词法召回结果按倒数排名格式化为检索输出。

    Args: by_id, lexical, query_lower, limit。
    """
    return (
        [
            format_search_row(
                by_id[point_id],
                is_exact=by_id[point_id].code.lower() == query_lower,
                score=1.0 / (_RRF_CONSTANT + rank),
            )
            for point_id, rank, _ in lexical[:limit]
        ],
        0,
    )


async def split_search(
    session: AsyncSession,
    vector_session: AsyncSession,
    *,
    query_lower: str,
    compact_query: str,
    tokens: Sequence[str],
    parameters: dict[str, Any],
) -> tuple[list[dict[str, object]], int]:
    """跨关系库与独立向量库执行有界 SQL 词法与 pgvector Top-K 混合召回。

    Args: session, vector_session, query_lower, compact_query, tokens,
        parameters。
    """
    source_id: uuid.UUID | None = parameters["source_id"]
    limit: int = int(parameters["limit"])
    signature: str | None = parameters["signature"]
    candidates = max(_DEFAULT_CANDIDATES, limit)
    by_id, lexical = await run_lexical_lane(
        session,
        source_id=source_id,
        query_lower=query_lower,
        compact_query=compact_query,
        tokens=tokens,
        candidates=candidates,
    )
    if signature is None:
        return format_lexical_only(
            by_id, lexical=lexical, query_lower=query_lower, limit=limit
        )
    scoped_ids = await _scoped_point_ids(session, source_id)
    if scoped_ids is not None and not scoped_ids:
        return [], 0
    semantic = await _resolve_semantic_hits(
        session,
        vector_session,
        by_id,
        parameters=parameters,
        scoped_ids=scoped_ids,
        candidates=candidates,
    )
    pending_count = await _estimate_pending_count(
        session,
        vector_session,
        source_id=source_id,
        signature=signature,
        scoped_ids=scoped_ids,
    )
    return fuse_results(
        by_id,
        lexical=lexical,
        semantic=semantic,
        query_lower=query_lower,
        limit=limit,
        pending_count=pending_count,
    )


def fuse_results(
    by_id: dict[uuid.UUID, CatalogPoint],
    *,
    lexical: Sequence[tuple[uuid.UUID, int, bool]],
    semantic: Sequence[tuple[uuid.UUID, int]],
    query_lower: str,
    limit: int,
    pending_count: int,
) -> tuple[list[dict[str, object]], int]:
    """按倒数排名融合词法与语义两路候选结果。

    Args: by_id, lexical, semantic, query_lower, limit, pending_count。
    """
    scores: dict[uuid.UUID, float] = {}
    for point_id, rank, is_full in lexical:
        weight = _FULL_LEXICAL_WEIGHT if is_full else _PARTIAL_WEIGHT
        scores[point_id] = scores.get(point_id, 0.0) + weight / (
            _RRF_CONSTANT + rank
        )
    for point_id, rank in semantic:
        scores[point_id] = scores.get(point_id, 0.0) + _PARTIAL_WEIGHT / (
            _RRF_CONSTANT + rank
        )
    ordered = sorted(
        scores.items(),
        key=lambda entry: (
            by_id[entry[0]].code.lower() != query_lower,
            -entry[1],
            entry[0],
        ),
    )
    return (
        [
            format_search_row(
                by_id[point_id],
                is_exact=by_id[point_id].code.lower() == query_lower,
                score=score,
                pending_count=pending_count,
            )
            for point_id, score in ordered[:limit]
        ],
        pending_count,
    )


def format_search_row(
    item: CatalogPoint,
    *,
    is_exact: bool,
    score: float,
    pending_count: int | None = None,
) -> dict[str, Any]:
    """将命中的点位目录项序列化为检索结果字典。

    Args: item, is_exact, score, pending_count。
    """
    payload: dict[str, Any] = {
        "id": item.point_id,
        "source_id": item.source_id,
        "node_key": item.node_key,
        "code": item.code,
        "name": item.name,
        "description": item.description,
        "unit": item.unit,
        "source_name": item.source_name,
        "source_protocol": item.source_protocol,
        "is_enabled": item.is_enabled,
        "is_exact": is_exact,
        "score": score,
    }
    if pending_count is not None:
        payload["pending_count"] = pending_count
    return payload

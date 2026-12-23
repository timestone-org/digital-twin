"""提供基于 Milvus 2.5 的采集点位词法与语义混合召回实现。"""

from __future__ import annotations

import uuid
from collections.abc import Mapping, Sequence
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import (
    MILVUS_CAPABILITIES,
    AsyncMilvusClient,
    MilvusError,
    MilvusSearchOptions,
    milvus_eq_filter,
)
from platform_server.apps.collect.crud.point_semantic_milvus_schema import (
    POINT_META_COLLECTION,
    point_embedding_collection,
)
from platform_server.apps.collect.crud.point_semantic_split import (
    CatalogPoint,
    load_catalog,
)
from platform_server.apps.collect.crud.point_semantic_split_search import (
    format_search_row,
    fuse_results,
    lexical_rank,
    load_lexical_candidates,
)
from platform_server.apps.collect.models import CollectPoint

_MIN_SEMANTIC_SIMILARITY = 0.58  # 语义召回最低点积相似度阈值
_DEFAULT_CANDIDATES = 40  # 单路召回默认候选上限
_LEXICAL_SQL_CAP = 200  # 关系库词法预过滤最大候选行数
_LEXICAL_CAP_FACTOR = 4  # 词法预过滤相对候选上限倍率
_SEARCH_LIMIT_FACTOR = 2  # 向量召回相对候选上限过采样倍率
_SEARCH_LIMIT_FLOOR = 64  # Milvus 向量召回下限
_SEARCH_LIMIT_CAP = 500  # Milvus 向量召回上限
_HNSW_EF_FLOOR = 256  # HNSW 检索参数 ef 下限
_HNSW_EF_FACTOR = 4  # HNSW 检索参数 ef 相对召回上限倍率
_RRF_CONSTANT = 60  # 倒数排名融合平滑常数


def _signature_source_filter(
    signature: str, source_id: uuid.UUID | None
) -> str:
    """构造按模型签名与可选数据源过滤的 Milvus 标量表达式。

    Args: signature, source_id。
    """
    expression = milvus_eq_filter("model_signature", signature)
    if source_id is not None:
        expression = (
            f"{expression} and {milvus_eq_filter('source_id', str(source_id))}"
        )
    return expression


async def _count_relational_points(
    session: AsyncSession, source_id: uuid.UUID | None
) -> int:
    """统计关系库中指定数据源或全量采集点位总数。Args: session, source_id。"""
    statement = select(func.count()).select_from(CollectPoint)
    if source_id is not None:
        statement = statement.where(CollectPoint.source_id == source_id)
    return int(await session.scalar(statement) or 0)


async def _hydrate_verified_hits(
    session: AsyncSession,
    by_id: dict[uuid.UUID, CatalogPoint],
    qualified: Sequence[tuple[uuid.UUID, str]],
    *,
    source_id: uuid.UUID | None,
    candidates: int,
) -> list[tuple[uuid.UUID, int]]:
    """补全缺失点位目录并按最新摘要过滤过期语义命中。

    Args: session, by_id, qualified, source_id, candidates。
    """
    missing_ids = [
        point_id for point_id, _ in qualified if point_id not in by_id
    ]
    if missing_ids:
        for item in await load_catalog(
            session, source_id=source_id, point_ids=missing_ids
        ):
            by_id[item.point_id] = item
    semantic: list[tuple[uuid.UUID, int]] = []
    seen_ids: set[uuid.UUID] = set()
    for point_id, content_hash in qualified:
        if point_id in seen_ids:
            continue
        item = by_id.get(point_id)
        if item is not None and item.content_hash == content_hash:
            seen_ids.add(point_id)
            semantic.append((point_id, len(semantic) + 1))
            if len(semantic) >= candidates:
                break
    return semantic


async def _milvus_semantic_hits(
    session: AsyncSession,
    client: AsyncMilvusClient,
    by_id: dict[uuid.UUID, CatalogPoint],
    *,
    parameters: Mapping[str, Any],
    candidates: int,
) -> list[tuple[uuid.UUID, int]]:
    """在 Milvus 向量集合召回近邻点位并核验相似度阈值与关系库最新摘要。

    Args: session, client, by_id, parameters, candidates。
    """
    probe: Sequence[float] | None = parameters["probe"]
    if (
        probe is None
        or not probe
        or len(probe) > MILVUS_CAPABILITIES.max_dimensions
    ):
        return []
    source_id: uuid.UUID | None = parameters["source_id"]
    signature: str = parameters["signature"]
    search_limit = min(
        max(candidates * _SEARCH_LIMIT_FACTOR, _SEARCH_LIMIT_FLOOR),
        _SEARCH_LIMIT_CAP,
    )
    options = MilvusSearchOptions(
        filter_expr=_signature_source_filter(signature, source_id),
        output_fields=("point_id", "content_hash"),
        metric_type="IP",
        search_params={
            "ef": max(_HNSW_EF_FLOOR, search_limit * _HNSW_EF_FACTOR)
        },
    )
    try:
        hits = await client.search(
            point_embedding_collection(len(probe)),
            vector=[float(component) for component in probe],
            anns_field="embedding",
            limit=search_limit,
            options=options,
        )
    except MilvusError as error:
        if error.is_collection_not_found:
            return []
        raise
    qualified: list[tuple[uuid.UUID, str]] = []
    for hit in hits:
        if hit.score < _MIN_SEMANTIC_SIMILARITY:
            continue
        raw_id = hit.fields.get("point_id") or hit.id
        try:
            point_id = uuid.UUID(str(raw_id))
        except ValueError:
            continue
        qualified.append((point_id, str(hit.fields.get("content_hash") or "")))
    return await _hydrate_verified_hits(
        session, by_id, qualified, source_id=source_id, candidates=candidates
    )


async def _milvus_pending_count(
    client: AsyncMilvusClient,
    *,
    total_points: int,
    signature: str,
    source_id: uuid.UUID | None,
) -> int:
    """结合关系库点位总数与 Milvus 已建索引数计算待建点位数。

    Args: client, total_points, signature, source_id。
    """
    if total_points == 0:
        return 0
    filter_expr = (
        f"{_signature_source_filter(signature, source_id)} "
        f"and {milvus_eq_filter('has_embedding', True)}"
    )
    try:
        indexed = await client.count(
            POINT_META_COLLECTION,
            filter_expr=filter_expr,
            consistency_level="Strong",
        )
    except MilvusError as error:
        if error.is_collection_not_found:
            indexed = 0
        else:
            raise
    return max(0, total_points - indexed)


async def milvus_search(
    session: AsyncSession,
    client: AsyncMilvusClient,
    *,
    query_lower: str,
    compact_query: str,
    tokens: Sequence[str],
    parameters: Mapping[str, Any],
) -> tuple[list[dict[str, object]], int]:
    """结合关系库词法通道与 Milvus 语义通道执行倒数排名融合检索。

    Args: session, client, query_lower, compact_query, tokens, parameters。
    """
    source_id: uuid.UUID | None = parameters["source_id"]
    limit = int(parameters["limit"])
    signature: str | None = parameters["signature"]
    candidates = max(_DEFAULT_CANDIDATES, limit)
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
    if signature is None:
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
    total_points = await _count_relational_points(session, source_id)
    if total_points == 0:
        return [], 0
    semantic = await _milvus_semantic_hits(
        session,
        client,
        by_id,
        parameters=parameters,
        candidates=candidates,
    )
    pending_count = await _milvus_pending_count(
        client,
        total_points=total_points,
        signature=signature,
        source_id=source_id,
    )
    return fuse_results(
        by_id,
        lexical=lexical,
        semantic=semantic,
        query_lower=query_lower,
        limit=limit,
        pending_count=pending_count,
    )

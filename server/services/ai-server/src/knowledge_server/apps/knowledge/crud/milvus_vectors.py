"""提供知识库摄取暂存、重嵌代次与存在性探测的 Milvus CRUD 实现。"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import cast

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud.milvus_maintenance import (
    BATCH_SIZE,
    chunked,
    count_ignoring_missing,
    delete_ignoring_missing,
    get_ignoring_missing,
    milvus_purge_base_vectors,
    milvus_purge_chunk_vectors,
    milvus_purge_document_vectors,
    milvus_sweep,
)
from knowledge_server.apps.knowledge.crud.milvus_schema import (
    KB_CHUNK_PREFIX,
    KB_GENERATION_PREFIX,
    discover_kb_collections,
    kb_chunk_collection,
    kb_chunk_collection_spec,
    kb_generation_collection,
    kb_generation_collection_spec,
    kb_ingest_collection,
    kb_ingest_collection_spec,
    validate_kb_dimensions,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeChunk,
    KnowledgeDocument,
    ReembeddingJob,
)
from lib.db import (
    MILVUS_CAPABILITIES,
    AsyncMilvusClient,
    datetime_to_us,
    milvus_eq_filter,
)
from lib.utils.timeutils import utcnow

__all__ = [
    "MilvusPublishTarget",
    "milvus_count_vectors",
    "milvus_discard",
    "milvus_has_current_vectors",
    "milvus_has_legacy_vectors",
    "milvus_purge_base_vectors",
    "milvus_purge_chunk_vectors",
    "milvus_purge_document_vectors",
    "milvus_put_vectors",
    "milvus_remaining",
    "milvus_stage",
    "milvus_sweep",
    "milvus_unverified_vectors",
    "milvus_write_staged_vectors",
]


@dataclass(frozen=True)
class MilvusPublishTarget:
    """封装摄取暂存向量写入活动索引所需的代次、标签与维数。"""

    generation: uuid.UUID | None
    tag: str
    dimensions: int


def _coerce_vector(raw: object, expected_dim: int) -> list[float] | None:
    """将 Milvus 返回的向量字段转换为定长浮点序列，非法时返回空值。

    Args: raw, expected_dim。
    """
    if not isinstance(raw, Sequence) or isinstance(raw, str | bytes):
        return None
    sequence = cast("Sequence[object]", raw)
    converted: list[float] = []
    for item in sequence:
        if isinstance(item, bool) or not isinstance(item, int | float):
            return None
        converted.append(float(item))
    if len(converted) != expected_dim:
        return None
    return converted


def _coerce_ordinal(raw: object) -> int | None:
    """将 Milvus 返回的分块序号字段解析为整数。Args: raw。"""
    if isinstance(raw, bool) or not isinstance(raw, int):
        return None
    return raw


async def milvus_stage(
    client: AsyncMilvusClient,
    document: uuid.UUID,
    attempt: uuid.UUID,
    first: int,
    vectors: Sequence[list[float]],
) -> None:
    """按原文序号向 Milvus 暂存集合写入一批摄取向量。

    Args: client, document, attempt, first, vectors。
    """
    if not vectors:
        return
    dim = validate_kb_dimensions(len(vectors[0]))
    if any(len(vector) != dim for vector in vectors):
        raise ValueError("同批暂存向量的维度必须一致")
    spec = kb_ingest_collection_spec(dim)
    await client.ensure_collection(spec)
    now_us = datetime_to_us(utcnow())
    doc_text = str(document)
    attempt_text = str(attempt)
    payload: list[dict[str, object]] = [
        {
            "entry_id": f"{doc_text}:{attempt_text}:{first + offset}",
            "document_id": doc_text,
            "attempt": attempt_text,
            "ordinal": first + offset,
            "created_at_us": now_us,
            "embedding": [float(component) for component in vector],
        }
        for offset, vector in enumerate(vectors)
    ]
    await client.upsert(spec.name, payload)


async def milvus_write_staged_vectors(
    session: AsyncSession,
    client: AsyncMilvusClient,
    base: uuid.UUID,
    document: uuid.UUID,
    attempt: uuid.UUID,
    target: MilvusPublishTarget,
) -> int:
    """从暂存集合读取本轮向量并写入活动块集合或代次集合。

    Args: session, client, base, document, attempt, target。
    """
    dim = validate_kb_dimensions(target.dimensions)
    rows = (
        await session.execute(
            select(KnowledgeChunk.ordinal, KnowledgeChunk.id).where(
                KnowledgeChunk.document_id == document,
                KnowledgeChunk.base_id == base,
            )
        )
    ).all()
    if not rows:
        return 0
    ordinal_to_chunk = {int(ordinal): chunk_id for ordinal, chunk_id in rows}
    doc_text = str(document)
    attempt_text = str(attempt)
    entry_ids = [
        f"{doc_text}:{attempt_text}:{ordinal}" for ordinal in ordinal_to_chunk
    ]
    staged, has_collection = await get_ignoring_missing(
        client,
        kb_ingest_collection(dim),
        entry_ids,
        output_fields=("ordinal", "embedding"),
    )
    if not has_collection:
        return 0
    matched: list[tuple[uuid.UUID, list[float]]] = []
    for item in staged:
        ordinal = _coerce_ordinal(item.get("ordinal"))
        if ordinal is None or ordinal not in ordinal_to_chunk:
            continue
        vector = _coerce_vector(item.get("embedding"), dim)
        if vector is None:
            continue
        matched.append((ordinal_to_chunk[ordinal], vector))
    if not matched:
        return 0
    if target.generation is None:
        return await _upsert_chunk_vectors(
            client, base, target.tag, dim, matched
        )
    return await _upsert_generation_vectors(
        client, target.generation, dim, matched
    )


async def _upsert_chunk_vectors(
    client: AsyncMilvusClient,
    base: uuid.UUID,
    tag: str,
    dim: int,
    matched: Sequence[tuple[uuid.UUID, list[float]]],
) -> int:
    """将匹配到的向量批量写入知识库分块向量集合。

    Args: client, base, tag, dim, matched。
    """
    spec = kb_chunk_collection_spec(dim)
    await client.ensure_collection(spec)
    now_us = datetime_to_us(utcnow())
    base_text = str(base)
    payload: list[dict[str, object]] = [
        {
            "chunk_id": str(chunk_id),
            "base_id": base_text,
            "embedding_model": tag,
            "updated_at_us": now_us,
            "embedding": vector,
        }
        for chunk_id, vector in matched
    ]
    await client.upsert(spec.name, payload)
    return len(payload)


async def _upsert_generation_vectors(
    client: AsyncMilvusClient,
    generation: uuid.UUID,
    dim: int,
    matched: Sequence[tuple[uuid.UUID, list[float]]],
) -> int:
    """将匹配到的向量批量写入知识库代次向量集合。

    Args: client, generation, dim, matched。
    """
    spec = kb_generation_collection_spec(dim)
    await client.ensure_collection(spec)
    gen_text = str(generation)
    payload: list[dict[str, object]] = [
        {
            "entry_id": f"{gen_text}:{chunk_id}",
            "generation_id": gen_text,
            "chunk_id": str(chunk_id),
            "embedding": vector,
        }
        for chunk_id, vector in matched
    ]
    await client.upsert(spec.name, payload)
    return len(payload)


async def milvus_discard(
    client: AsyncMilvusClient,
    document: uuid.UUID,
    attempt: uuid.UUID,
    dimensions: int,
) -> None:
    """清理指定文档单次摄取尝试对应的暂存向量。

    Args: client, document, attempt, dimensions。
    """
    dim = validate_kb_dimensions(dimensions)
    filter_expr = (
        f'{milvus_eq_filter("document_id", str(document))} and '
        f'{milvus_eq_filter("attempt", str(attempt))}'
    )
    await delete_ignoring_missing(
        client, kb_ingest_collection(dim), filter_expr=filter_expr
    )


async def milvus_has_legacy_vectors(
    session: AsyncSession,
    client: AsyncMilvusClient,
    base: uuid.UUID,
) -> bool:
    """检查指定知识库在 Milvus 分块集合中是否存在非历史分块的旧向量。

    Args: session, client, base。
    """
    chunk_ids = [
        str(chunk_id)
        for chunk_id in (
            await session.scalars(
                select(KnowledgeChunk.id)
                .join(
                    KnowledgeDocument,
                    KnowledgeDocument.id == KnowledgeChunk.document_id,
                )
                .where(
                    KnowledgeChunk.base_id == base,
                    KnowledgeDocument.source_revision_state.is_distinct_from(
                        "historical"
                    ),
                )
            )
        ).all()
    ]
    if not chunk_ids:
        return False
    base_text = str(base)
    base_filter = milvus_eq_filter("base_id", base_text)
    for collection in await discover_kb_collections(client, KB_CHUNK_PREFIX):
        if (
            await count_ignoring_missing(
                client, collection, filter_expr=base_filter
            )
            <= 0
        ):
            continue
        for batch in chunked(chunk_ids):
            found, has_collection = await get_ignoring_missing(
                client, collection, batch, output_fields=("base_id",)
            )
            if not has_collection:
                break
            if any(str(row.get("base_id", "")) == base_text for row in found):
                return True
    return False


async def milvus_unverified_vectors(
    session: AsyncSession,
    client: AsyncMilvusClient,
    bases: list[uuid.UUID],
) -> set[uuid.UUID]:
    """批量探测缺少来源认证的知识库在 Milvus 中是否存在当前分块向量。

    Args: session, client, bases。
    """
    if not bases:
        return set()
    chunk_rows = (
        await session.execute(
            select(KnowledgeChunk.base_id, KnowledgeChunk.id)
            .join(
                KnowledgeDocument,
                KnowledgeDocument.id == KnowledgeChunk.document_id,
            )
            .where(
                KnowledgeChunk.base_id.in_(bases),
                func.coalesce(
                    KnowledgeDocument.source_revision_state, "current"
                )
                == "current",
            )
        )
    ).all()
    if not chunk_rows:
        return set()
    chunk_to_base = {str(chunk_id): base_id for base_id, chunk_id in chunk_rows}
    remaining_bases = set(bases)
    verified: set[uuid.UUID] = set()
    for collection in await discover_kb_collections(client, KB_CHUNK_PREFIX):
        if not remaining_bases:
            break
        candidates = [
            chunk_text
            for chunk_text, base_id in chunk_to_base.items()
            if base_id in remaining_bases
        ]
        for batch in chunked(candidates):
            found, has_collection = await get_ignoring_missing(
                client, collection, batch, output_fields=("base_id",)
            )
            if not has_collection:
                break
            for row in found:
                chunk_text = str(row.get("chunk_id", ""))
                expected_base = chunk_to_base.get(chunk_text)
                if expected_base is not None and str(
                    row.get("base_id", "")
                ) == str(expected_base):
                    verified.add(expected_base)
                    remaining_bases.discard(expected_base)
    return verified


async def milvus_has_current_vectors(
    session: AsyncSession,
    client: AsyncMilvusClient,
    document: KnowledgeDocument,
) -> bool:
    """核验文档全部分块在 Milvus 中是否均已具备当前活动空间或代次向量。

    Args: session, client, document。
    """
    base = await session.get(KnowledgeBase, document.base_id)
    if (
        base is None
        or base.embedding_space_id is None
        or document.chunk_count <= 0
    ):
        return False
    chunk_ids = [
        str(chunk_id)
        for chunk_id in (
            await session.scalars(
                select(KnowledgeChunk.id).where(
                    KnowledgeChunk.document_id == document.id
                )
            )
        ).all()
    ]
    if len(chunk_ids) != document.chunk_count:
        return False
    if base.active_embedding_generation_id is None:
        return await _has_current_chunk_vectors(
            client,
            base=base,
            chunk_ids=chunk_ids,
            expected_count=document.chunk_count,
        )
    return await _has_current_generation_vectors(
        client,
        base=base,
        generation_id=base.active_embedding_generation_id,
        chunk_ids=chunk_ids,
        expected_count=document.chunk_count,
    )


async def _has_current_chunk_vectors(
    client: AsyncMilvusClient,
    *,
    base: KnowledgeBase,
    chunk_ids: Sequence[str],
    expected_count: int,
) -> bool:
    """核验分块集合中全部目标分块均带有当前空间标签。

    Args: client, base, chunk_ids, expected_count。
    """
    expected_tag = f"space:{base.embedding_space_id}"
    collections = await _target_collections(
        client, base.dimensions, KB_CHUNK_PREFIX, kb_chunk_collection
    )
    matched: set[str] = set()
    for collection in collections:
        missing = [
            chunk_text for chunk_text in chunk_ids if chunk_text not in matched
        ]
        if not missing:
            break
        found, _ = await get_ignoring_missing(
            client, collection, missing, output_fields=("embedding_model",)
        )
        for row in found:
            if str(row.get("embedding_model", "")) == expected_tag:
                chunk_text = str(row.get("chunk_id", ""))
                if chunk_text:
                    matched.add(chunk_text)
    return len(matched) == expected_count


async def _has_current_generation_vectors(
    client: AsyncMilvusClient,
    *,
    base: KnowledgeBase,
    generation_id: uuid.UUID,
    chunk_ids: Sequence[str],
    expected_count: int,
) -> bool:
    """核验活动代次集合中包含全部目标分块向量。

    Args: client, base, generation_id, chunk_ids, expected_count。
    """
    gen_text = str(generation_id)
    collections = await _target_collections(
        client,
        base.dimensions,
        KB_GENERATION_PREFIX,
        kb_generation_collection,
    )
    matched: set[str] = set()
    for collection in collections:
        missing_entries = [
            f"{gen_text}:{chunk_text}"
            for chunk_text in chunk_ids
            if chunk_text not in matched
        ]
        if not missing_entries:
            break
        found, _ = await get_ignoring_missing(
            client,
            collection,
            missing_entries,
            output_fields=("generation_id", "chunk_id"),
        )
        for row in found:
            if str(row.get("generation_id", "")) == gen_text:
                chunk_text = str(row.get("chunk_id", ""))
                if chunk_text:
                    matched.add(chunk_text)
    return len(matched) == expected_count


async def _target_collections(
    client: AsyncMilvusClient,
    dimensions: int | None,
    prefix: str,
    builder: Callable[[int], str],
) -> list[str]:
    """根据已知维度返回精确集合名，维度未知时自动发现同前缀全部集合。

    Args: client, dimensions, prefix, builder。
    """
    if (
        dimensions is not None
        and 1 <= dimensions <= MILVUS_CAPABILITIES.max_dimensions
    ):
        return [builder(dimensions)]
    return await discover_kb_collections(client, prefix)


async def _load_chunk_id_page(
    session: AsyncSession,
    base_id: uuid.UUID,
    cursor: uuid.UUID | None,
) -> list[uuid.UUID]:
    """按键集游标读取知识库非历史文档的下一页分块主键列表。

    Args: session, base_id, cursor。
    """
    page_query = (
        select(KnowledgeChunk.id)
        .join(
            KnowledgeDocument,
            KnowledgeDocument.id == KnowledgeChunk.document_id,
        )
        .where(
            KnowledgeChunk.base_id == base_id,
            KnowledgeDocument.source_revision_state.is_distinct_from(
                "historical"
            ),
        )
        .order_by(KnowledgeChunk.id.asc())
        .limit(BATCH_SIZE)
    )
    if cursor is not None:
        page_query = page_query.where(KnowledgeChunk.id > cursor)
    return list((await session.scalars(page_query)).all())


async def milvus_remaining(
    session: AsyncSession,
    client: AsyncMilvusClient,
    job: ReembeddingJob,
    limit: int,
) -> list[tuple[uuid.UUID, str]]:
    """通过关系库主键键集分页与 Milvus 批量读取找出待重嵌分块正文。

    Args: session, client, job, limit。
    """
    if limit <= 0:
        return []
    collection = kb_generation_collection(job.target_dimensions)
    job_text = str(job.id)
    cursor: uuid.UUID | None = None
    missing_ids: list[uuid.UUID] = []
    has_collection = True
    while len(missing_ids) < limit:
        page_ids = await _load_chunk_id_page(session, job.base_id, cursor)
        if not page_ids:
            break
        cursor = page_ids[-1]
        existing: set[str] = set()
        if has_collection:
            entry_ids = [f"{job_text}:{chunk_id}" for chunk_id in page_ids]
            found, has_collection = await get_ignoring_missing(
                client, collection, entry_ids, output_fields=("chunk_id",)
            )
            existing = {
                str(row.get("chunk_id", ""))
                for row in found
                if row.get("chunk_id") is not None
            }
        for chunk_id in page_ids:
            if str(chunk_id) not in existing:
                missing_ids.append(chunk_id)
                if len(missing_ids) >= limit:
                    break
    if not missing_ids:
        return []
    rows = (
        (
            await session.execute(
                select(KnowledgeChunk.id, KnowledgeChunk.text)
                .where(KnowledgeChunk.id.in_(missing_ids))
                .order_by(KnowledgeChunk.id.asc())
            )
        )
        .tuples()
        .all()
    )
    return [(identity, body) for identity, body in rows]


async def milvus_put_vectors(
    client: AsyncMilvusClient,
    generation: uuid.UUID,
    rows: Sequence[tuple[uuid.UUID, list[float]]],
) -> None:
    """将一批整库重嵌代次向量幂等写入 Milvus 代次集合。

    Args: client, generation, rows。
    """
    if not rows:
        return
    dim = validate_kb_dimensions(len(rows[0][1]))
    if any(len(vector) != dim for _, vector in rows):
        raise ValueError("同批代次向量的维度必须一致")
    await _upsert_generation_vectors(
        client,
        generation,
        dim,
        [
            (chunk_id, [float(component) for component in vector])
            for chunk_id, vector in rows
        ],
    )


async def milvus_count_vectors(
    client: AsyncMilvusClient,
    identity: uuid.UUID,
    dimensions: int = 0,
) -> int:
    """统计指定代次在 Milvus 代次集合中实际写入的向量总数。

    Args: client, identity, dimensions。
    """
    filter_expr = milvus_eq_filter("generation_id", str(identity))
    if dimensions > 0:
        return await count_ignoring_missing(
            client,
            kb_generation_collection(dimensions),
            filter_expr=filter_expr,
        )
    total = 0
    for collection in await discover_kb_collections(
        client, KB_GENERATION_PREFIX
    ):
        total += await count_ignoring_missing(
            client, collection, filter_expr=filter_expr
        )
    return total

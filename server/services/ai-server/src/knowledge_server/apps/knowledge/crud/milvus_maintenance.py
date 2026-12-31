"""提供知识库 Milvus 向量的通用容错读写辅助、后台清扫与级联清理能力。"""

from __future__ import annotations

import uuid
from collections.abc import Iterator, Sequence
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud.milvus_schema import (
    KB_CHUNK_PREFIX,
    KB_GENERATION_PREFIX,
    KB_INGEST_PREFIX,
    discover_kb_collections,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeDocument,
    ReembeddingJob,
)
from lib.db import (
    AsyncMilvusClient,
    MilvusError,
    datetime_to_us,
    milvus_eq_filter,
    milvus_in_filter,
)
from lib.utils.timeutils import utcnow

BATCH_SIZE = 500  # 单批主键查询与删除条数上限
_SWEEP_STAGING_AGE_S = 3600  # 过期摄取暂存向量回收阈值秒数
_SWEEP_QUERY_FLOOR = 200  # 单次过期暂存扫描最小候选条数
_SWEEP_QUERY_CAP = 16384  # 单次标量查询条数上限


def chunked[ItemT](
    items: Sequence[ItemT], size: int = BATCH_SIZE
) -> Iterator[Sequence[ItemT]]:
    """按固定批次大小切片遍历序列。Args: items, size。"""
    for start in range(0, len(items), size):
        yield items[start : start + size]


def parse_uuid(raw: object) -> uuid.UUID | None:
    """将标量值安全解析为 UUID，非法时返回空值。Args: raw。"""
    if not isinstance(raw, str):
        return None
    try:
        return uuid.UUID(raw)
    except ValueError:
        return None


async def get_ignoring_missing(
    client: AsyncMilvusClient,
    collection: str,
    ids: Sequence[str],
    *,
    output_fields: Sequence[str] = (),
) -> tuple[list[dict[str, object]], bool]:
    """按主键强一致读取记录，集合缺失时返回空列表及 False 标记。

    Args: client, collection, ids, output_fields。
    """
    try:
        rows = await client.get(
            collection,
            ids,
            output_fields=output_fields,
            consistency_level="Strong",
        )
    except MilvusError as error:
        if error.is_collection_not_found:
            return [], False
        raise
    return rows, True


async def count_ignoring_missing(
    client: AsyncMilvusClient,
    collection: str,
    *,
    filter_expr: str = "",
) -> int:
    """统计集合内满足过滤条件的实体数，集合缺失时返回 0。

    Args: client, collection, filter_expr。
    """
    try:
        return await client.count(
            collection,
            filter_expr=filter_expr,
            consistency_level="Strong",
        )
    except MilvusError as error:
        if error.is_collection_not_found:
            return 0
        raise


async def query_ignoring_missing(
    client: AsyncMilvusClient,
    collection: str,
    *,
    filter_expr: str = "",
    output_fields: Sequence[str] = (),
    limit: int | None = None,
) -> list[dict[str, object]]:
    """执行强一致标量查询，集合缺失时返回空列表。

    Args: client, collection, filter_expr, output_fields, limit。
    """
    try:
        return await client.query(
            collection,
            filter_expr=filter_expr,
            output_fields=output_fields,
            limit=limit,
            consistency_level="Strong",
        )
    except MilvusError as error:
        if error.is_collection_not_found:
            return []
        raise


async def delete_ignoring_missing(
    client: AsyncMilvusClient,
    collection: str,
    *,
    filter_expr: str = "",
    ids: Sequence[str] | None = None,
) -> None:
    """按过滤条件或主键列表删除实体，集合缺失时静默忽略。

    Args: client, collection, filter_expr, ids。
    """
    try:
        await client.delete(collection, filter_expr=filter_expr, ids=ids)
    except MilvusError as error:
        if not error.is_collection_not_found:
            raise


async def milvus_sweep(
    session: AsyncSession, client: AsyncMilvusClient, limit: int
) -> int:
    """分批清理非活动终态代次向量与已终态或已删除文档的过期暂存向量。

    Args: session, client, limit。
    """
    if limit <= 0:
        return 0
    removed_generations = await _sweep_generations(session, client, limit)
    removed_staging = await _sweep_staging(session, client, limit)
    return removed_generations + removed_staging


async def _sweep_generations(
    session: AsyncSession, client: AsyncMilvusClient, limit: int
) -> int:
    """清理未处于活动状态的已终态重嵌代次向量。Args: session, client, limit。"""
    stale_generations = list(
        (
            await session.scalars(
                select(ReembeddingJob.id)
                .join(
                    KnowledgeBase,
                    KnowledgeBase.id == ReembeddingJob.base_id,
                )
                .where(
                    ReembeddingJob.status.in_(
                        ("failed", "cancelled", "succeeded")
                    ),
                    KnowledgeBase.active_embedding_generation_id.is_distinct_from(
                        ReembeddingJob.id
                    ),
                )
                .limit(200)
            )
        ).all()
    )
    if not stale_generations:
        return 0
    gen_filter = milvus_in_filter(
        "generation_id", [str(gen_id) for gen_id in stale_generations]
    )
    removed = 0
    for collection in await discover_kb_collections(
        client, KB_GENERATION_PREFIX
    ):
        quota = limit - removed
        if quota <= 0:
            break
        rows = await query_ignoring_missing(
            client,
            collection,
            filter_expr=gen_filter,
            output_fields=("entry_id",),
            limit=quota,
        )
        entry_ids = [
            str(row["entry_id"]) for row in rows if row.get("entry_id")
        ]
        if not entry_ids:
            continue
        await delete_ignoring_missing(client, collection, ids=entry_ids)
        removed += len(entry_ids)
    return removed


async def _sweep_staging(
    session: AsyncSession, client: AsyncMilvusClient, limit: int
) -> int:
    """清理超过保留期且文档已终态或已删除的摄取暂存向量。

    Args: session, client, limit。
    """
    cutoff_us = datetime_to_us(
        utcnow() - timedelta(seconds=_SWEEP_STAGING_AGE_S)
    )
    removed = 0
    for collection in await discover_kb_collections(client, KB_INGEST_PREFIX):
        quota = limit - removed
        if quota <= 0:
            break
        scan_limit = min(
            max(quota * 2, _SWEEP_QUERY_FLOOR),
            _SWEEP_QUERY_CAP,
        )
        aged_rows = await query_ignoring_missing(
            client,
            collection,
            filter_expr=f"created_at_us < {cutoff_us}",
            output_fields=("entry_id", "document_id"),
            limit=scan_limit,
        )
        if not aged_rows:
            continue
        eligible_ids = await _filter_sweepable_staging(
            session, aged_rows, quota
        )
        if not eligible_ids:
            continue
        await delete_ignoring_missing(client, collection, ids=eligible_ids)
        removed += len(eligible_ids)
    return removed


async def _filter_sweepable_staging(
    session: AsyncSession,
    aged_rows: Sequence[dict[str, object]],
    quota: int,
) -> list[str]:
    """根据关系库文档状态筛选可安全回收的暂存向量主键列表。

    Args: session, aged_rows, quota。
    """
    doc_uuids: list[uuid.UUID] = []
    seen_docs: set[uuid.UUID] = set()
    for row in aged_rows:
        parsed = parse_uuid(row.get("document_id"))
        if parsed is not None and parsed not in seen_docs:
            seen_docs.add(parsed)
            doc_uuids.append(parsed)
    statuses: dict[str, str] = {}
    if doc_uuids:
        found = (
            await session.execute(
                select(KnowledgeDocument.id, KnowledgeDocument.status).where(
                    KnowledgeDocument.id.in_(doc_uuids)
                )
            )
        ).all()
        statuses = {str(doc_id): str(status) for doc_id, status in found}
    eligible: list[str] = []
    for row in aged_rows:
        entry_id = row.get("entry_id")
        if not isinstance(entry_id, str) or not entry_id:
            continue
        status = statuses.get(str(row.get("document_id", "")))
        if status is None or status in ("ready", "failed"):
            eligible.append(entry_id)
            if len(eligible) >= quota:
                break
    return eligible


async def milvus_purge_chunk_vectors(
    client: AsyncMilvusClient, chunk_ids: Sequence[uuid.UUID]
) -> None:
    """跨全部分块与代次集合清理指定知识块对应的 Milvus 向量。

    Args: client, chunk_ids。
    """
    ids = list(dict.fromkeys(str(chunk_id) for chunk_id in chunk_ids))
    if not ids:
        return
    for collection in await discover_kb_collections(client, KB_CHUNK_PREFIX):
        await delete_ignoring_missing(client, collection, ids=ids)
    for collection in await discover_kb_collections(
        client, KB_GENERATION_PREFIX
    ):
        for batch in chunked(ids):
            await delete_ignoring_missing(
                client,
                collection,
                filter_expr=milvus_in_filter("chunk_id", batch),
            )


async def milvus_purge_document_vectors(
    client: AsyncMilvusClient,
    document_ids: Sequence[uuid.UUID],
    chunk_ids: Sequence[uuid.UUID],
) -> None:
    """清理已删文档关联的分块、代次及摄取暂存 Milvus 向量。

    Args: client, document_ids, chunk_ids。
    """
    await milvus_purge_chunk_vectors(client, chunk_ids)
    doc_ids = list(dict.fromkeys(str(doc_id) for doc_id in document_ids))
    if not doc_ids:
        return
    for collection in await discover_kb_collections(client, KB_INGEST_PREFIX):
        for batch in chunked(doc_ids):
            await delete_ignoring_missing(
                client,
                collection,
                filter_expr=milvus_in_filter("document_id", batch),
            )


async def milvus_purge_base_vectors(
    client: AsyncMilvusClient,
    base_id: uuid.UUID,
    *,
    document_ids: Sequence[uuid.UUID],
    generation_ids: Sequence[uuid.UUID],
) -> None:
    """清理已删知识库关联的全部分块、代次与摄取暂存 Milvus 向量。

    Args: client, base_id, document_ids, generation_ids。
    """
    base_filter = milvus_eq_filter("base_id", str(base_id))
    for collection in await discover_kb_collections(client, KB_CHUNK_PREFIX):
        await delete_ignoring_missing(
            client, collection, filter_expr=base_filter
        )
    gen_ids = list(dict.fromkeys(str(gen_id) for gen_id in generation_ids))
    if gen_ids:
        for collection in await discover_kb_collections(
            client, KB_GENERATION_PREFIX
        ):
            for batch in chunked(gen_ids):
                await delete_ignoring_missing(
                    client,
                    collection,
                    filter_expr=milvus_in_filter("generation_id", batch),
                )
    doc_ids = list(dict.fromkeys(str(doc_id) for doc_id in document_ids))
    if doc_ids:
        for collection in await discover_kb_collections(
            client, KB_INGEST_PREFIX
        ):
            for batch in chunked(doc_ids):
                await delete_ignoring_missing(
                    client,
                    collection,
                    filter_expr=milvus_in_filter("document_id", batch),
                )

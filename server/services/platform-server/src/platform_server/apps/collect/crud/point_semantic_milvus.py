"""提供基于 Milvus 2.5 的采集点位语义索引读写、状态统计与清理能力。"""

from __future__ import annotations

import uuid
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import (
    AsyncMilvusClient,
    MilvusError,
    datetime_to_us,
    milvus_eq_filter,
)
from lib.utils.timeutils import utcnow
from platform_server.apps.collect.crud.point_semantic_milvus_schema import (
    POINT_EMBEDDING_PREFIX,
    POINT_META_COLLECTION,
    POINT_META_DUMMY_VECTOR,
    point_embedding_collection,
    point_embedding_collection_spec,
    point_meta_collection_spec,
    validate_point_dimensions,
)
from platform_server.apps.collect.crud.point_semantic_milvus_search import (
    milvus_search,
)
from platform_server.apps.collect.crud.point_semantic_split import (
    load_catalog,
    load_digest_page,
    load_hash_page,
)
from platform_server.apps.collect.models import CollectPoint

__all__ = [
    "POINT_EMBEDDING_PREFIX",
    "POINT_META_COLLECTION",
    "POINT_META_DUMMY_VECTOR",
    "milvus_dominant_signature",
    "milvus_index_stats",
    "milvus_pending",
    "milvus_reset_failed_cooldown",
    "milvus_save_many",
    "milvus_search",
    "point_embedding_collection",
    "point_embedding_collection_spec",
    "point_meta_collection_spec",
    "purge_point_embeddings_milvus",
    "validate_point_dimensions",
]

_SCAN_PAGE_SIZE = 2000  # 关系库键集分页批大小
_RETRY_COOLDOWN_S = 60  # 失败嵌入记录重试冷却秒数
_RESET_COOLDOWN_BACKDATE_S = 120  # 重置失败冷却回退秒数
_QUERY_BATCH_LIMIT = 16384  # 单次标量查询返回条数上限
_EPOCH_UTC = datetime(1970, 1, 1, tzinfo=UTC)  # 时间戳换算 UTC 纪元


@dataclass(frozen=True)
class _WritePlan:
    """封装单批点位向量写入、元数据回写与旧维度清理计划。"""

    vectors_by_dim: dict[int, list[dict[str, object]]]
    meta_rows: list[dict[str, object]]
    deletes_by_dim: dict[int, list[str]]


@dataclass
class _StatsAccumulator:
    """累计点位向量构建进度统计指标。"""

    total: int = 0
    indexed: int = 0
    failed: int = 0
    active_indexed: int = 0
    last_indexed_us: int | None = None


def _as_int(raw: object) -> int:
    """将 Milvus 标量字段安全转换为整数。Args: raw。"""
    if isinstance(raw, bool):
        return int(raw)
    if isinstance(raw, int):
        return raw
    if isinstance(raw, str) and raw.strip().lstrip("-").isdigit():
        return int(raw.strip())
    return 0


def _us_to_datetime(timestamp_us: int) -> datetime:
    """将 UTC 纪元微秒整数还原为带 UTC 时区的时刻对象。Args: timestamp_us。"""
    return _EPOCH_UTC + timedelta(microseconds=timestamp_us)


async def _load_point_id_page(
    session: AsyncSession, *, after_id: uuid.UUID | None, limit: int
) -> list[uuid.UUID]:
    """按主键键集分页读取关系库中的点位标识列表。

    Args: session, after_id, limit。
    """
    statement = (
        select(CollectPoint.id).order_by(CollectPoint.id.asc()).limit(limit)
    )
    if after_id is not None:
        statement = statement.where(CollectPoint.id > after_id)
    return list((await session.scalars(statement)).all())


async def _get_meta_batch(
    client: AsyncMilvusClient,
    point_ids: Sequence[uuid.UUID],
    output_fields: Sequence[str],
) -> tuple[dict[uuid.UUID, dict[str, object]], bool]:
    """按点位标识批量读取元数据集合行并标识集合缺失状态。

    Args: client, point_ids, output_fields。
    """
    if not point_ids:
        return {}, False
    try:
        rows = await client.get(
            POINT_META_COLLECTION,
            [str(point_id) for point_id in point_ids],
            output_fields=output_fields,
            consistency_level="Strong",
        )
    except MilvusError as error:
        if error.is_collection_not_found:
            return {}, True
        raise
    found: dict[uuid.UUID, dict[str, object]] = {}
    for row in rows:
        raw_id = row.get("point_id")
        if raw_id is None:
            continue
        try:
            parsed_id = uuid.UUID(str(raw_id))
        except ValueError:
            continue
        found[parsed_id] = row
    return found, False


async def milvus_dominant_signature(
    session: AsyncSession, client: AsyncMilvusClient
) -> str | None:
    """统计 Milvus 中与现存点位匹配且有效向量占比最高的模型签名。

    Args: session, client。
    """
    counts: Counter[str] = Counter()
    latest_us: dict[str, int] = {}
    cursor: uuid.UUID | None = None
    while page := await _load_point_id_page(
        session, after_id=cursor, limit=_SCAN_PAGE_SIZE
    ):
        cursor = page[-1]
        meta_rows, is_missing = await _get_meta_batch(
            client,
            page,
            ("point_id", "model_signature", "has_embedding", "updated_at_us"),
        )
        if is_missing:
            return None
        for row in meta_rows.values():
            if not bool(row.get("has_embedding", False)):
                continue
            signature = str(row.get("model_signature") or "")
            if not signature:
                continue
            counts[signature] += 1
            updated_us = _as_int(row.get("updated_at_us"))
            if signature not in latest_us or updated_us > latest_us[signature]:
                latest_us[signature] = updated_us
    if not counts:
        return None
    return max(
        counts,
        key=lambda signature: (counts[signature], latest_us.get(signature, 0)),
    )


def _accumulate_stats_page(
    accumulator: _StatsAccumulator,
    page: Sequence[tuple[uuid.UUID, str]],
    meta_rows: Mapping[uuid.UUID, Mapping[str, object]],
    *,
    target_signature: str | None,
    active_signature: str | None,
) -> None:
    """按单页点位哈希与元数据累计构建统计计数。

    Args: accumulator, page, meta_rows, target_signature, active_signature。
    """
    accumulator.total += len(page)
    for point_id, content_hash in page:
        row = meta_rows.get(point_id)
        if row is None:
            continue
        row_signature = str(row.get("model_signature") or "")
        row_hash = str(row.get("content_hash") or "")
        has_embedding = bool(row.get("has_embedding", False))
        updated_us = _as_int(row.get("updated_at_us"))
        if target_signature is not None and row_signature == target_signature:
            if has_embedding and (
                accumulator.last_indexed_us is None
                or updated_us > accumulator.last_indexed_us
            ):
                accumulator.last_indexed_us = updated_us
            if row_hash == content_hash:
                if has_embedding:
                    accumulator.indexed += 1
                else:
                    accumulator.failed += 1
        if (
            active_signature is not None
            and row_signature == active_signature
            and row_hash == content_hash
            and has_embedding
        ):
            accumulator.active_indexed += 1


async def milvus_index_stats(
    session: AsyncSession,
    client: AsyncMilvusClient,
    *,
    target_signature: str | None,
    active_signature: str | None,
) -> tuple[int, int, int, int, datetime | None]:
    """按键集分页比对关系点位摘要与 Milvus 元数据以统计构建进度。

    Args: session, client, target_signature, active_signature。
    """
    accumulator = _StatsAccumulator()
    is_meta_missing = target_signature is None and active_signature is None
    cursor: uuid.UUID | None = None
    while page := await load_hash_page(
        session, after_id=cursor, limit=_SCAN_PAGE_SIZE
    ):
        cursor = page[-1][0]
        if is_meta_missing:
            meta_rows: dict[uuid.UUID, dict[str, object]] = {}
        else:
            meta_rows, is_meta_missing = await _get_meta_batch(
                client,
                [entry[0] for entry in page],
                (
                    "point_id",
                    "content_hash",
                    "model_signature",
                    "has_embedding",
                    "updated_at_us",
                ),
            )
        _accumulate_stats_page(
            accumulator,
            page,
            meta_rows,
            target_signature=target_signature,
            active_signature=active_signature,
        )
    last_indexed_at = (
        _us_to_datetime(accumulator.last_indexed_us)
        if accumulator.last_indexed_us is not None
        else None
    )
    return (
        accumulator.total,
        accumulator.indexed,
        accumulator.failed,
        accumulator.active_indexed,
        last_indexed_at,
    )


async def milvus_reset_failed_cooldown(
    client: AsyncMilvusClient, signature: str
) -> int:
    """将指定签名下失败点位元数据的更新时间回退以立即解除重试冷却。

    Args: client, signature。
    """
    filter_expr = (
        f"{milvus_eq_filter('model_signature', signature)} "
        f"and {milvus_eq_filter('has_embedding', False)}"
    )
    try:
        rows = await client.query(
            POINT_META_COLLECTION,
            filter_expr=filter_expr,
            output_fields=(
                "point_id",
                "source_id",
                "content_hash",
                "model_signature",
                "has_embedding",
                "dimensions",
                "updated_at_us",
            ),
            limit=_QUERY_BATCH_LIMIT,
            consistency_level="Strong",
        )
    except MilvusError as error:
        if error.is_collection_not_found:
            return 0
        raise
    if not rows:
        return 0
    backdated_us = datetime_to_us(
        utcnow() - timedelta(seconds=_RESET_COOLDOWN_BACKDATE_S)
    )
    updated_rows: list[dict[str, object]] = [
        {
            "point_id": str(row["point_id"]),
            "source_id": str(row.get("source_id") or ""),
            "content_hash": str(row.get("content_hash") or ""),
            "model_signature": str(row.get("model_signature") or signature),
            "has_embedding": False,
            "dimensions": _as_int(row.get("dimensions")),
            "updated_at_us": backdated_us,
            "dummy_vec": list(POINT_META_DUMMY_VECTOR),
        }
        for row in rows
        if row.get("point_id") is not None
    ]
    if not updated_rows:
        return 0
    await client.upsert(POINT_META_COLLECTION, updated_rows)
    return len(updated_rows)


def _classify_pending_row(
    row: Mapping[str, object],
    *,
    content_hash: str,
    signature: str,
    cutoff_us: int,
) -> tuple[int, str] | None:
    """判定已存在元数据行是否需重新嵌入，冷却期内返回 None。

    Args: row, content_hash, signature, cutoff_us。
    """
    row_hash = str(row.get("content_hash") or "")
    row_sig = str(row.get("model_signature") or "")
    has_embedding = bool(row.get("has_embedding", False))
    updated_us = _as_int(row.get("updated_at_us"))
    is_stale = (
        row_hash != content_hash or row_sig != signature or not has_embedding
    )
    if not is_stale:
        return None
    is_in_cooldown = (
        row_hash == content_hash
        and row_sig == signature
        and not has_embedding
        and updated_us >= cutoff_us
    )
    if is_in_cooldown:
        return None
    return updated_us, row_sig


async def milvus_pending(
    session: AsyncSession,
    client: AsyncMilvusClient,
    signature: str,
    batch_size: int,
) -> list[tuple[uuid.UUID, str, str, str | None]]:
    """按键集分页筛选待生成或冷却期满待重试的点位批次。

    Args: session, client, signature, batch_size。
    """
    if batch_size <= 0:
        return []
    cutoff_us = datetime_to_us(utcnow() - timedelta(seconds=_RETRY_COOLDOWN_S))
    unindexed: list[tuple[uuid.UUID, str, str, str | None]] = []
    stale: list[tuple[int, uuid.UUID, str, str, str | None]] = []
    is_meta_missing = False
    cursor: uuid.UUID | None = None
    while page := await load_digest_page(
        session, after_id=cursor, limit=_SCAN_PAGE_SIZE
    ):
        cursor = page[-1][0]
        if is_meta_missing:
            meta_rows: dict[uuid.UUID, dict[str, object]] = {}
        else:
            meta_rows, is_meta_missing = await _get_meta_batch(
                client,
                [entry[0] for entry in page],
                (
                    "point_id",
                    "content_hash",
                    "model_signature",
                    "has_embedding",
                    "updated_at_us",
                ),
            )
        for point_id, content, content_hash in page:
            row = meta_rows.get(point_id)
            if row is None:
                unindexed.append((point_id, content_hash, content, None))
                if len(unindexed) >= batch_size:
                    return unindexed[:batch_size]
                continue
            classified = _classify_pending_row(
                row,
                content_hash=content_hash,
                signature=signature,
                cutoff_us=cutoff_us,
            )
            if classified is not None:
                updated_us, row_sig = classified
                stale.append(
                    (updated_us, point_id, content_hash, content, row_sig)
                )
    stale.sort(key=lambda entry: (entry[0], entry[1]))
    needed = batch_size - len(unindexed)
    return unindexed + [
        (entry[1], entry[2], entry[3], entry[4]) for entry in stale[:needed]
    ]


def _plan_milvus_writes(
    valid_entries: Sequence[
        tuple[uuid.UUID, uuid.UUID, str, str | None, list[float] | None]
    ],
    prior_rows: Mapping[uuid.UUID, Mapping[str, object]],
    signature: str,
    now_us: int,
) -> _WritePlan:
    """应用覆盖守卫并拆分向量写入、元数据回写与旧维度删除批次。

    Args: valid_entries, prior_rows, signature, now_us。
    """
    vectors_by_dim: dict[int, list[dict[str, object]]] = defaultdict(list)
    meta_rows: list[dict[str, object]] = []
    deletes_by_dim: dict[int, list[str]] = defaultdict(list)
    for (
        point_id,
        source_id,
        content_hash,
        previous_signature,
        vector,
    ) in valid_entries:
        prior = prior_rows.get(point_id)
        prior_has_embedding = False
        prior_dimensions = 0
        if prior is not None:
            prior_sig = str(prior.get("model_signature") or "")
            prior_hash = str(prior.get("content_hash") or "")
            prior_has_embedding = bool(prior.get("has_embedding", False))
            prior_dimensions = _as_int(prior.get("dimensions"))
            is_signature_matched = prior_sig in {signature, previous_signature}
            can_overwrite = (
                vector is not None
                or not prior_has_embedding
                or prior_hash != content_hash
            )
            if not (is_signature_matched and can_overwrite):
                continue
        point_key = str(point_id)
        source_key = str(source_id)
        new_dimensions = 0
        if vector is not None:
            new_dimensions = validate_point_dimensions(len(vector))
            vectors_by_dim[new_dimensions].append(
                {
                    "point_id": point_key,
                    "source_id": source_key,
                    "model_signature": signature,
                    "content_hash": content_hash,
                    "embedding": [float(component) for component in vector],
                }
            )
        meta_rows.append(
            {
                "point_id": point_key,
                "source_id": source_key,
                "content_hash": content_hash,
                "model_signature": signature,
                "has_embedding": vector is not None,
                "dimensions": new_dimensions,
                "updated_at_us": now_us,
                "dummy_vec": list(POINT_META_DUMMY_VECTOR),
            }
        )
        if (
            prior_has_embedding
            and prior_dimensions > 0
            and (vector is None or prior_dimensions != new_dimensions)
        ):
            deletes_by_dim[prior_dimensions].append(point_key)
    return _WritePlan(
        vectors_by_dim=dict(vectors_by_dim),
        meta_rows=meta_rows,
        deletes_by_dim=dict(deletes_by_dim),
    )


async def milvus_save_many(
    session: AsyncSession,
    client: AsyncMilvusClient,
    items: Sequence[tuple[uuid.UUID, str, str | None]],
    signature: str,
    vectors: Sequence[list[float] | None],
) -> None:
    """核对点位最新摘要与写入守卫后按向量、元数据与旧维度清理顺序落盘。

    Args: session, client, items, signature, vectors。
    """
    if not items:
        return
    batch_ids = [item[0] for item in items]
    catalog_by_id = {
        entry.point_id: entry
        for entry in await load_catalog(session, point_ids=batch_ids)
    }
    valid_entries = [
        (
            point_id,
            catalog_by_id[point_id].source_id,
            content_hash,
            previous_signature,
            vector,
        )
        for (point_id, content_hash, previous_signature), vector in zip(
            items, vectors, strict=True
        )
        if point_id in catalog_by_id
        and catalog_by_id[point_id].content_hash == content_hash
    ]
    if not valid_entries:
        return
    await client.ensure_collection(point_meta_collection_spec())
    prior_rows, _ = await _get_meta_batch(
        client,
        [entry[0] for entry in valid_entries],
        (
            "point_id",
            "content_hash",
            "model_signature",
            "has_embedding",
            "dimensions",
        ),
    )
    plan = _plan_milvus_writes(
        valid_entries,
        prior_rows,
        signature,
        datetime_to_us(utcnow()),
    )
    if not plan.meta_rows:
        return
    for dim, vector_rows in plan.vectors_by_dim.items():
        await client.ensure_collection(point_embedding_collection_spec(dim))
        await client.upsert(point_embedding_collection(dim), vector_rows)
    await client.upsert(POINT_META_COLLECTION, plan.meta_rows)
    for old_dim, ids_to_delete in plan.deletes_by_dim.items():
        try:
            await client.delete(
                point_embedding_collection(old_dim),
                ids=list(dict.fromkeys(ids_to_delete)),
            )
        except MilvusError as error:
            if not error.is_collection_not_found:
                raise


async def purge_point_embeddings_milvus(
    client: AsyncMilvusClient, point_ids: Sequence[uuid.UUID]
) -> None:
    """按点位标识清理对应维度向量集合与元数据集合中的嵌入记录。

    Args: client, point_ids。
    """
    unique_ids = [str(point_id) for point_id in dict.fromkeys(point_ids)]
    if not unique_ids:
        return
    try:
        meta_rows = await client.get(
            POINT_META_COLLECTION,
            unique_ids,
            output_fields=("point_id", "dimensions"),
            consistency_level="Strong",
        )
    except MilvusError as error:
        if error.is_collection_not_found:
            return
        raise
    ids_by_dim: dict[int, list[str]] = defaultdict(list)
    for row in meta_rows:
        raw_id = row.get("point_id")
        dim = _as_int(row.get("dimensions"))
        if raw_id is not None and dim > 0:
            ids_by_dim[dim].append(str(raw_id))
    for dim, dim_ids in ids_by_dim.items():
        try:
            await client.delete(
                point_embedding_collection(dim),
                ids=list(dict.fromkeys(dim_ids)),
            )
        except MilvusError as error:
            if not error.is_collection_not_found:
                raise
    try:
        await client.delete(POINT_META_COLLECTION, ids=unique_ids)
    except MilvusError as error:
        if not error.is_collection_not_found:
            raise

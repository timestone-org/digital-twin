"""提供跨关系库与独立向量库的采集点位语义索引读写与混合检索实现。"""

from __future__ import annotations

import hashlib
import uuid
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import Row, delete, func, select, text
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import dialect_name_of
from lib.utils.timeutils import utcnow
from platform_server.apps.collect.models import (
    CollectPoint,
    CollectPointEmbedding,
    CollectSource,
)

_PROTOCOL_LABELS: dict[str, str] = {  # 协议标识到语义补充词映射
    "modbus_tcp": "PLC Modbus TCP",
    "s7": "PLC Siemens S7",
    "opcua": "OPC UA",
    "http": "HTTP API",
}
_RETRY_COOLDOWN_S = 60  # 失败嵌入记录重试冷却秒数
_CATALOG_CHUNK_SIZE = 1000  # 关系库键集分页批大小
_SCAN_CHUNK_SIZE = 2000  # 轻量元组扫描批大小
_EPOCH_UTC = datetime(1970, 1, 1, tzinfo=UTC)  # 时间比较兜底纪元


def _as_utc(value: datetime | None) -> datetime:
    """将可选时间统一转换为带 UTC 时区的可比较时刻。Args: value。"""
    if value is None:
        return _EPOCH_UTC
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


@dataclass(frozen=True)
class CatalogPoint:
    """从关系库读取的采集点位语义目录条目。"""

    point_id: uuid.UUID
    source_id: uuid.UUID
    node_key: str
    code: str
    name: str
    description: str | None
    unit: str | None
    source_name: str
    source_protocol: str
    is_enabled: bool
    content: str
    content_hash: str


@dataclass(frozen=True)
class StoredEmbeddingMeta:
    """从向量库读取的轻量化点位嵌入元数据（不含浮点向量体）。"""

    point_id: uuid.UUID
    content_hash: str
    model_signature: str
    has_embedding: bool
    updated_at: datetime | None


def _build_raw_content(
    code: str,
    name: str,
    description: str | None,
    source_name: str,
    source_description: str | None,
    unit: str | None,
    protocol: str,
) -> tuple[str, str]:
    """基于轻量列元组生成点位语义文本及 MD5 摘要，避免 ORM 实体构造。

    Args: code, name, description, source_name, source_description,
        unit, protocol。
    """
    parts = [
        part
        for part in (
            code,
            name,
            description,
            source_name,
            source_description,
            unit,
            protocol,
            _PROTOCOL_LABELS.get(protocol),
        )
        if part is not None
    ]
    content = "\n".join(parts)
    digest = hashlib.md5(content.encode("utf-8"), usedforsecurity=False)
    return content, digest.hexdigest()


def build_point_content(
    point: CollectPoint, source: CollectSource
) -> tuple[str, str]:
    """按统一拼接口径生成点位语义文本及 MD5 摘要。

    Args: point, source。
    """
    return _build_raw_content(
        point.code,
        point.name,
        point.description,
        source.name,
        source.description,
        point.unit,
        source.protocol,
    )


def to_catalog_point(
    point: CollectPoint, source: CollectSource
) -> CatalogPoint:
    """将点位与数据源行组装为目录视图对象。Args: point, source。"""
    content, digest = build_point_content(point, source)
    return CatalogPoint(
        point_id=point.id,
        source_id=point.source_id,
        node_key=f"{point.source_id}:{point.code}",
        code=point.code,
        name=point.name,
        description=point.description,
        unit=point.unit,
        source_name=source.name,
        source_protocol=source.protocol,
        is_enabled=source.is_enabled,
        content=content,
        content_hash=digest,
    )


async def load_catalog(
    session: AsyncSession,
    *,
    source_id: uuid.UUID | None = None,
    point_ids: Sequence[uuid.UUID] | None = None,
) -> list[CatalogPoint]:
    """按数据源或指定点位集从关系库加载点位语义目录。

    Args: session, source_id, point_ids。
    """
    if point_ids is not None:
        unique_ids = list(dict.fromkeys(point_ids))
        if not unique_ids:
            return []
        collected: list[CatalogPoint] = []
        for offset in range(0, len(unique_ids), _CATALOG_CHUNK_SIZE):
            batch = unique_ids[offset : offset + _CATALOG_CHUNK_SIZE]
            stmt = (
                select(CollectPoint, CollectSource)
                .join(CollectSource, CollectSource.id == CollectPoint.source_id)
                .where(CollectPoint.id.in_(batch))
            )
            if source_id is not None:
                stmt = stmt.where(CollectPoint.source_id == source_id)
            for point, source in (await session.execute(stmt)).all():
                collected.append(to_catalog_point(point, source))
        return collected
    statement = select(CollectPoint, CollectSource).join(
        CollectSource, CollectSource.id == CollectPoint.source_id
    )
    if source_id is not None:
        statement = statement.where(CollectPoint.source_id == source_id)
    rows = (await session.execute(statement)).all()
    return [to_catalog_point(point, source) for point, source in rows]


async def load_embedding_metadata(
    vector_session: AsyncSession,
    point_ids: Sequence[uuid.UUID] | None = None,
) -> dict[uuid.UUID, StoredEmbeddingMeta]:
    """仅投影点位嵌入元数据列（零浮点数组网络传输）。

    Args: vector_session, point_ids。
    """
    is_pg = dialect_name_of(vector_session) == "postgresql"
    if point_ids is None:
        rows = (
            await vector_session.execute(
                select(
                    CollectPointEmbedding.point_id,
                    CollectPointEmbedding.content_hash,
                    CollectPointEmbedding.model_signature,
                    CollectPointEmbedding.embedding.is_not(None),
                    CollectPointEmbedding.updated_at,
                )
            )
        ).all()
        return {
            row[0]: StoredEmbeddingMeta(
                point_id=row[0],
                content_hash=row[1],
                model_signature=row[2],
                has_embedding=bool(row[3]),
                updated_at=row[4],
            )
            for row in rows
        }
    unique_ids = list(dict.fromkeys(point_ids))
    if not unique_ids:
        return {}
    found: dict[uuid.UUID, StoredEmbeddingMeta] = {}
    chunk = 10_000 if is_pg else _CATALOG_CHUNK_SIZE
    for offset in range(0, len(unique_ids), chunk):
        batch = unique_ids[offset : offset + chunk]
        if is_pg:
            rows = (
                await vector_session.execute(
                    text(
                        "SELECT point_id, content_hash, model_signature, "
                        "(embedding IS NOT NULL) AS has_embedding, updated_at "
                        "FROM platform.collect_point_embeddings "
                        "WHERE point_id = ANY(CAST(:ids AS uuid[]))"
                    ),
                    {"ids": batch},
                )
            ).all()
        else:
            rows = (
                await vector_session.execute(
                    select(
                        CollectPointEmbedding.point_id,
                        CollectPointEmbedding.content_hash,
                        CollectPointEmbedding.model_signature,
                        CollectPointEmbedding.embedding.is_not(None),
                        CollectPointEmbedding.updated_at,
                    ).where(CollectPointEmbedding.point_id.in_(batch))
                )
            ).all()
        for row in rows:
            found[row[0]] = StoredEmbeddingMeta(
                point_id=row[0],
                content_hash=row[1],
                model_signature=row[2],
                has_embedding=bool(row[3]),
                updated_at=row[4],
            )
    return found


async def purge_point_embeddings(
    vector_session: AsyncSession, point_ids: Sequence[uuid.UUID]
) -> None:
    """分库模式下删除指定点位在独立向量库中的嵌入记录。

    Args: vector_session, point_ids。
    """
    unique_ids = list(dict.fromkeys(point_ids))
    if not unique_ids:
        return
    if dialect_name_of(vector_session) == "postgresql":
        await vector_session.execute(
            text(
                "DELETE FROM platform.collect_point_embeddings "
                "WHERE point_id = ANY(CAST(:ids AS uuid[]))"
            ),
            {"ids": unique_ids},
        )
        return
    for offset in range(0, len(unique_ids), _CATALOG_CHUNK_SIZE):
        batch = unique_ids[offset : offset + _CATALOG_CHUNK_SIZE]
        await vector_session.execute(
            delete(CollectPointEmbedding).where(
                CollectPointEmbedding.point_id.in_(batch)
            )
        )


async def split_dominant_signature(
    session: AsyncSession, vector_session: AsyncSession
) -> str | None:
    """跨关系库与向量库统计现存有效向量占比最高的模型签名（零向量体拉取）。

    Args: session, vector_session。
    """
    has_point = await session.scalar(select(CollectPoint.id).limit(1))
    if has_point is None:
        return None
    if dialect_name_of(vector_session) == "postgresql":
        return await vector_session.scalar(
            text(
                "SELECT model_signature "
                "FROM platform.collect_point_embeddings "
                "WHERE embedding IS NOT NULL "
                "GROUP BY model_signature "
                "ORDER BY count(*) DESC, max(updated_at) DESC "
                "LIMIT 1"
            )
        )
    metadata = await load_embedding_metadata(vector_session)
    counts: Counter[str] = Counter()
    latest: dict[str, datetime] = {}
    for row in metadata.values():
        if not row.has_embedding:
            continue
        counts[row.model_signature] += 1
        if row.updated_at is not None:
            previous = latest.get(row.model_signature)
            if previous is None or row.updated_at > previous:
                latest[row.model_signature] = row.updated_at
    if not counts:
        return None
    return max(
        counts,
        key=lambda signature: (
            counts[signature],
            _as_utc(latest.get(signature)),
        ),
    )


async def _load_point_content_rows(
    session: AsyncSession,
    *,
    after_id: uuid.UUID | None,
    limit: int,
) -> list[
    Row[
        tuple[
            uuid.UUID,
            str,
            str,
            str | None,
            str,
            str | None,
            str | None,
            str,
        ]
    ]
]:
    """按主键键集分页读取用于拼装点位语义文本的轻量列元组。

    Args: session, after_id, limit。
    """
    stmt = (
        select(
            CollectPoint.id,
            CollectPoint.code,
            CollectPoint.name,
            CollectPoint.description,
            CollectSource.name,
            CollectSource.description,
            CollectPoint.unit,
            CollectSource.protocol,
        )
        .join(CollectSource, CollectSource.id == CollectPoint.source_id)
        .order_by(CollectPoint.id.asc())
        .limit(limit)
    )
    if after_id is not None:
        stmt = stmt.where(CollectPoint.id > after_id)
    return list((await session.execute(stmt)).all())


async def load_hash_page(
    session: AsyncSession,
    *,
    after_id: uuid.UUID | None,
    limit: int,
) -> list[tuple[uuid.UUID, str]]:
    """仅返回主键与 MD5 摘要，供统计进度时避免缓存完整文本正文。

    Args: session, after_id, limit。
    """
    rows = await _load_point_content_rows(
        session, after_id=after_id, limit=limit
    )
    return [
        (
            row[0],
            _build_raw_content(
                row[1], row[2], row[3], row[4], row[5], row[6], row[7]
            )[1],
        )
        for row in rows
    ]


async def load_digest_page(
    session: AsyncSession,
    *,
    after_id: uuid.UUID | None,
    limit: int,
) -> list[tuple[uuid.UUID, str, str]]:
    """按主键键集分页读取轻量点位内容摘要，零 ORM 实例水合开销。

    Args: session, after_id, limit。
    """
    rows = await _load_point_content_rows(
        session, after_id=after_id, limit=limit
    )
    return [
        (
            row[0],
            *_build_raw_content(
                row[1], row[2], row[3], row[4], row[5], row[6], row[7]
            ),
        )
        for row in rows
    ]


async def _fast_pg_stale_candidates(
    session: AsyncSession,
    vector_session: AsyncSession,
    *,
    signature: str,
    cutoff: datetime,
    batch_size: int,
) -> list[tuple[uuid.UUID, str, str, str | None]] | None:
    """稳态下直接从 PG 向量库挑出签名过期或冷却期满的失败点位（零全表扫描）。

    Args: session, vector_session, signature, cutoff, batch_size。
    """
    if dialect_name_of(vector_session) != "postgresql":
        return None
    point_count = int(
        await session.scalar(select(func.count()).select_from(CollectPoint))
        or 0
    )
    if point_count == 0:
        return []
    emb_count = int(
        await vector_session.scalar(
            text("SELECT count(*) FROM platform.collect_point_embeddings")
        )
        or 0
    )
    if emb_count < point_count:
        return None
    stale_rows = (
        await vector_session.execute(
            text(
                "SELECT point_id, model_signature "
                "FROM platform.collect_point_embeddings "
                "WHERE model_signature <> :sig "
                "   OR (embedding IS NULL AND updated_at < :cutoff) "
                "ORDER BY updated_at ASC, point_id ASC "
                "LIMIT :limit"
            ),
            {"sig": signature, "cutoff": cutoff, "limit": batch_size},
        )
    ).all()
    if not stale_rows:
        return None
    prior_sigs: dict[uuid.UUID, str] = {
        row[0]: str(row[1]) for row in stale_rows
    }
    catalog = {
        item.point_id: item
        for item in await load_catalog(session, point_ids=list(prior_sigs))
    }
    hits: list[tuple[uuid.UUID, str, str, str | None]] = [
        (
            point_id,
            catalog[point_id].content_hash,
            catalog[point_id].content,
            prior_sigs[point_id],
        )
        for point_id in prior_sigs
        if point_id in catalog
    ]
    return hits if hits else None


async def split_index_stats(
    session: AsyncSession,
    vector_session: AsyncSession,
    *,
    target_signature: str | None,
    active_signature: str | None,
) -> tuple[int, int, int, int, datetime | None]:
    """轻量元组扫描与单次向量元数据拉取汇总构建进度（零向量体、零 ORM 构造）。

    Args: session, vector_session, target_signature, active_signature。
    """
    total = 0
    indexed = 0
    failed = 0
    active_indexed = 0
    last_indexed_at: datetime | None = None
    metadata = await load_embedding_metadata(vector_session)
    cursor: uuid.UUID | None = None
    while page := await load_hash_page(
        session, after_id=cursor, limit=_SCAN_CHUNK_SIZE
    ):
        total += len(page)
        cursor = page[-1][0]
        for point_id, content_hash in page:
            row = metadata.get(point_id)
            if row is None:
                continue
            if (
                target_signature is not None
                and row.model_signature == target_signature
            ):
                if (
                    row.has_embedding
                    and row.updated_at is not None
                    and (
                        last_indexed_at is None
                        or _as_utc(row.updated_at) > _as_utc(last_indexed_at)
                    )
                ):
                    last_indexed_at = row.updated_at
                if row.content_hash == content_hash:
                    if row.has_embedding:
                        indexed += 1
                    else:
                        failed += 1
            if (
                active_signature is not None
                and row.model_signature == active_signature
                and row.content_hash == content_hash
                and row.has_embedding
            ):
                active_indexed += 1
    return total, indexed, failed, active_indexed, last_indexed_at


async def split_pending(
    session: AsyncSession,
    vector_session: AsyncSession,
    signature: str,
    batch_size: int,
) -> list[tuple[uuid.UUID, str, str, str | None]]:
    """稳态直查向量库并结合轻量元组键集分页筛选待嵌入点位（零向量体拉取）。

    Args: session, vector_session, signature, batch_size。
    """
    if batch_size <= 0:
        return []
    cutoff = utcnow() - timedelta(seconds=_RETRY_COOLDOWN_S)
    fast = await _fast_pg_stale_candidates(
        session,
        vector_session,
        signature=signature,
        cutoff=cutoff,
        batch_size=batch_size,
    )
    if fast is not None:
        return fast
    metadata = await load_embedding_metadata(vector_session)
    unindexed: list[tuple[uuid.UUID, str, str, str | None]] = []
    stale: list[tuple[datetime, uuid.UUID, str, str, str | None]] = []
    cursor: uuid.UUID | None = None
    while page := await load_digest_page(
        session, after_id=cursor, limit=_SCAN_CHUNK_SIZE
    ):
        cursor = page[-1][0]
        for point_id, content, content_hash in page:
            row = metadata.get(point_id)
            if row is None:
                unindexed.append((point_id, content_hash, content, None))
                if len(unindexed) >= batch_size:
                    return unindexed[:batch_size]
                continue
            is_stale = (
                row.content_hash != content_hash
                or row.model_signature != signature
                or not row.has_embedding
            )
            if not is_stale:
                continue
            if (
                row.updated_at is not None
                and row.content_hash == content_hash
                and row.model_signature == signature
                and not row.has_embedding
                and _as_utc(row.updated_at) >= _as_utc(cutoff)
            ):
                continue
            stale.append(
                (
                    _as_utc(row.updated_at),
                    point_id,
                    content_hash,
                    content,
                    row.model_signature,
                )
            )
    stale.sort(key=lambda entry: (entry[0], entry[1]))
    needed = batch_size - len(unindexed)
    return unindexed + [
        (entry[1], entry[2], entry[3], entry[4]) for entry in stale[:needed]
    ]


async def _save_many_postgres(
    vector_session: AsyncSession,
    valid_entries: Sequence[
        tuple[uuid.UUID, str, str | None, list[float] | None]
    ],
    signature: str,
) -> None:
    """在 PostgreSQL 向量库上以单条条件 UPSERT 批量保存点位嵌入。

    Args: vector_session, valid_entries, signature。
    """
    await vector_session.execute(
        text("""
            INSERT INTO platform.collect_point_embeddings (
                point_id, content_hash, model_signature, embedding
            )
            VALUES (
                :point_id, :content_hash, :signature,
                CAST(:embedding AS double precision[])
            )
            ON CONFLICT (point_id) DO UPDATE SET
                content_hash = EXCLUDED.content_hash,
                model_signature = EXCLUDED.model_signature,
                embedding = EXCLUDED.embedding,
                updated_at = now()
            WHERE (
                platform.collect_point_embeddings.model_signature
                    = EXCLUDED.model_signature
                OR platform.collect_point_embeddings.model_signature
                    = :previous_signature
            )
            AND (
                EXCLUDED.embedding IS NOT NULL
                OR platform.collect_point_embeddings.embedding IS NULL
                OR platform.collect_point_embeddings.content_hash
                    <> EXCLUDED.content_hash
            )
        """),
        [
            {
                "point_id": point_id,
                "content_hash": content_hash,
                "signature": signature,
                "previous_signature": previous_signature,
                "embedding": vector,
            }
            for (
                point_id,
                content_hash,
                previous_signature,
                vector,
            ) in valid_entries
        ],
    )


async def _save_many_portable(
    vector_session: AsyncSession,
    valid_entries: Sequence[
        tuple[uuid.UUID, str, str | None, list[float] | None]
    ],
    signature: str,
) -> None:
    """在非 PostgreSQL 向量库上单次批量合并写入点位嵌入。

    Args: vector_session, valid_entries, signature。
    """
    existing = await load_embedding_metadata(
        vector_session, [entry[0] for entry in valid_entries]
    )
    now = utcnow()
    rows: list[dict[str, Any]] = []
    for point_id, content_hash, previous_signature, vector in valid_entries:
        prior = existing.get(point_id)
        if prior is not None:
            matches_signature = prior.model_signature in {
                signature,
                previous_signature,
            }
            allows_overwrite = (
                vector is not None
                or not prior.has_embedding
                or prior.content_hash != content_hash
            )
            if not (matches_signature and allows_overwrite):
                continue
        rows.append(
            {
                "point_id": point_id,
                "content_hash": content_hash,
                "model_signature": signature,
                "embedding": vector,
                "updated_at": now,
            }
        )
    if not rows:
        return
    stmt = mysql_dialect.insert(CollectPointEmbedding).values(rows)
    await vector_session.execute(
        stmt.on_duplicate_key_update(
            content_hash=stmt.inserted.content_hash,
            model_signature=stmt.inserted.model_signature,
            embedding=stmt.inserted.embedding,
            updated_at=stmt.inserted.updated_at,
        )
    )


async def split_save_many(
    session: AsyncSession,
    vector_session: AsyncSession,
    items: Sequence[tuple[uuid.UUID, str, str | None]],
    signature: str,
    vectors: Sequence[list[float] | None],
) -> None:
    """仅核对本批点位关系摘要后批量写入向量库嵌入记录。

    Args: session, vector_session, items, signature, vectors。
    """
    if not items:
        return
    batch_ids = [item[0] for item in items]
    catalog_by_id = {
        item.point_id: item.content_hash
        for item in await load_catalog(session, point_ids=batch_ids)
    }
    valid_entries = [
        (point_id, content_hash, previous_signature, vector)
        for (point_id, content_hash, previous_signature), vector in zip(
            items, vectors, strict=True
        )
        if catalog_by_id.get(point_id) == content_hash
    ]
    if not valid_entries:
        return
    if dialect_name_of(vector_session) == "postgresql":
        await _save_many_postgres(vector_session, valid_entries, signature)
        return
    await _save_many_portable(vector_session, valid_entries, signature)

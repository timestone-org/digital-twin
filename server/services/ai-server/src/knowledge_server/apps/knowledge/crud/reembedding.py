"""同一知识库的重嵌任务、语料计数和审计。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import and_, func, not_, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud import content_lock
from knowledge_server.apps.knowledge.crud.milvus_vectors import (
    milvus_count_vectors,
    milvus_put_vectors,
    milvus_remaining,
    milvus_sweep,
)
from knowledge_server.apps.knowledge.crud.session_route import (
    is_split_vector,
    milvus_client_of,
    vector_session_of,
)
from knowledge_server.apps.knowledge.crud.vector_format import (
    literal,
    vector_statement,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeChunk,
    KnowledgeDocument,
    ReembeddingAudit,
    ReembeddingJob,
)
from knowledge_server.settings import WIDE_EMBEDDING_DIMENSIONS
from knowledge_server.vector_session import index_dimensions
from lib.db import (
    RowLockMode,
    clock_now_expr,
    count_where,
    dialect_name_of,
    lock_rows,
    utc_now,
)
from lib.utils.ids import uuid7

ACTIVE = ("pending", "running")  # 在途任务状态集合
_SPLIT_SCAN_BATCH_SIZE = 512  # 分库模式每页核对的分块主键上限

__all__ = [
    "ACTIVE",
    "AuditActor",
    "Corpus",
    "active",
    "add_audit",
    "chunks_are_referenceable",
    "claim",
    "complete_deferred_documents",
    "corpus",
    "count_vectors",
    "deferred_are_writable",
    "get_job",
    "index_dimensions",
    "list_jobs",
    "lock_base",
    "owns",
    "previous",
    "put_vectors",
    "remaining",
    "sweep",
]


@dataclass(frozen=True)
class Corpus:
    """知识库文档数、块数与未就绪文档数统计。"""

    documents: int
    chunks: int
    unready: int


async def corpus(session: AsyncSession, base_id: uuid.UUID) -> Corpus:
    """统计每篇文档已持久化的原文块。Args: session, base_id。"""
    chunk_counts = (
        select(
            KnowledgeChunk.document_id.label("document_id"),
            func.count().label("chunk_rows"),
        )
        .where(KnowledgeChunk.base_id == base_id)
        .group_by(KnowledgeChunk.document_id)
        .subquery("chunk_counts")
    )
    unready_cond = or_(
        and_(
            KnowledgeDocument.status != "ready",
            not_(
                and_(
                    KnowledgeDocument.status == "failed",
                    KnowledgeDocument.embedding_deferred.is_(True),
                )
            ),
        ),
        chunk_counts.c.chunk_rows.is_(None),
        KnowledgeDocument.chunk_count != chunk_counts.c.chunk_rows,
    )
    row = (
        (
            await session.execute(
                select(
                    func.count(),
                    func.coalesce(func.sum(chunk_counts.c.chunk_rows), 0),
                    count_where(unready_cond),
                )
                .select_from(KnowledgeDocument)
                .outerjoin(
                    chunk_counts,
                    chunk_counts.c.document_id == KnowledgeDocument.id,
                )
                .where(
                    KnowledgeDocument.base_id == base_id,
                    KnowledgeDocument.source_revision_state.is_distinct_from(
                        "historical"
                    ),
                )
            )
        )
        .tuples()
        .one()
    )
    return Corpus(int(row[0]), int(row[1]), int(row[2]))


async def lock_base(
    session: AsyncSession, base_id: uuid.UUID
) -> KnowledgeBase | None:
    """串行化同库内容修订与代次操作。Args: session, base_id。"""
    statement = lock_rows(
        select(KnowledgeBase)
        .where(KnowledgeBase.id == base_id)
        .execution_options(populate_existing=True),
        dialect_name=dialect_name_of(session),
        mode=RowLockMode.NO_KEY_UPDATE,
    )
    return await session.scalar(statement)


async def active(
    session: AsyncSession, base_id: uuid.UUID
) -> ReembeddingJob | None:
    """读取当前在途任务。Args: session, base_id。"""
    return await session.scalar(
        select(ReembeddingJob).where(
            ReembeddingJob.base_id == base_id, ReembeddingJob.status.in_(ACTIVE)
        )
    )


async def previous(
    session: AsyncSession, base_id: uuid.UUID, actor: uuid.UUID, key: str
) -> ReembeddingJob | None:
    """读取同一账号已提交的操作。Args: session, base_id, actor, key。"""
    return await session.scalar(
        select(ReembeddingJob).where(
            ReembeddingJob.base_id == base_id,
            ReembeddingJob.requested_by == actor,
            ReembeddingJob.request_key_hash == key,
        )
    )


async def get_job(
    session: AsyncSession,
    base_id: uuid.UUID,
    identity: uuid.UUID,
    *,
    should_lock: bool = False,
) -> ReembeddingJob | None:
    """只取本库的任务。Args: session, base_id, identity, should_lock。"""
    statement = (
        select(ReembeddingJob)
        .where(ReembeddingJob.base_id == base_id, ReembeddingJob.id == identity)
        .execution_options(populate_existing=True)
    )
    if should_lock:
        statement = statement.with_for_update()
    return await session.scalar(statement)


async def list_jobs(
    session: AsyncSession, base_id: uuid.UUID, offset: int, limit: int
) -> tuple[Sequence[ReembeddingJob], int]:
    """读取有限页任务。Args: session, base_id, offset, limit。"""
    match = ReembeddingJob.base_id == base_id
    total = await session.scalar(
        select(func.count()).select_from(ReembeddingJob).where(match)
    )
    rows = await session.scalars(
        select(ReembeddingJob)
        .where(match)
        .order_by(ReembeddingJob.created_at.desc(), ReembeddingJob.id.desc())
        .offset(offset)
        .limit(limit)
    )
    return rows.all(), total or 0


@dataclass(frozen=True)
class AuditActor:
    """重嵌管理审计操作者信息。"""

    identity: uuid.UUID
    source_ip: str | None
    trace: str
    prior_space: str | None = None
    prior_generation: uuid.UUID | None = None


def add_audit(
    session: AsyncSession,
    job: ReembeddingJob,
    actor: AuditActor,
    action: str,
) -> None:
    """记录一次管理操作。Args: session, job, actor, action。"""
    session.add(
        ReembeddingAudit(
            base_id=job.base_id,
            job_id=job.id,
            actor_id=actor.identity,
            source_ip=actor.source_ip,
            prior_space_id=actor.prior_space,
            prior_generation_id=actor.prior_generation,
            action=action,
            trace_id=actor.trace,
        )
    )


async def claim(
    session: AsyncSession, lease_seconds: int
) -> tuple[ReembeddingJob, uuid.UUID] | None:
    """认领下一批或接手到期任务，返回任务记录与新签发的租约令牌。

    Args: session, lease_seconds。
    """
    now = (await session.execute(select(clock_now_expr(session)))).scalar_one()
    row = await session.scalar(
        select(ReembeddingJob)
        .where(
            ReembeddingJob.status.in_(ACTIVE),
            (
                ReembeddingJob.lease_token.is_(None)
                | (ReembeddingJob.lease_expires_at < now)
            ),
        )
        .order_by(ReembeddingJob.created_at, ReembeddingJob.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if row is None:
        return None
    token = uuid7()
    row.status = "running"
    row.lease_token = token
    row.lease_expires_at = now + timedelta(seconds=lease_seconds)
    return (row, token)


async def owns(
    session: AsyncSession,
    base_id: uuid.UUID,
    job_id: uuid.UUID,
    token: uuid.UUID,
) -> ReembeddingJob | None:
    """核对当前工作租约。Args: session, base_id, job_id, token。"""
    return await session.scalar(
        select(ReembeddingJob)
        .where(
            ReembeddingJob.base_id == base_id,
            ReembeddingJob.id == job_id,
            ReembeddingJob.status == "running",
            ReembeddingJob.lease_token == token,
            ReembeddingJob.lease_expires_at > clock_now_expr(session),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _split_remaining(
    session: AsyncSession, job: ReembeddingJob, limit: int
) -> list[tuple[uuid.UUID, str]]:
    """分库模式下按键集扫描关系库分块并在独立向量库核对缺失项。

    Args: session, job, limit。
    """
    if limit <= 0:
        return []
    vector_session = vector_session_of(session)
    existing_sql = vector_statement(
        text(
            "SELECT chunk_id FROM knowledge.kb_generation_embeddings "
            "WHERE generation_id = :job "
            "AND chunk_id = ANY(CAST(:ids AS uuid[]))"
        ),
        job.target_dimensions,
    )
    cursor: uuid.UUID | None = None
    missing_ids: list[uuid.UUID] = []
    while len(missing_ids) < limit:
        page_query = (
            select(KnowledgeChunk.id)
            .join(
                KnowledgeDocument,
                KnowledgeDocument.id == KnowledgeChunk.document_id,
            )
            .where(
                KnowledgeChunk.base_id == job.base_id,
                KnowledgeDocument.source_revision_state.is_distinct_from(
                    "historical"
                ),
            )
            .order_by(KnowledgeChunk.id.asc())
            .limit(_SPLIT_SCAN_BATCH_SIZE)
        )
        if cursor is not None:
            page_query = page_query.where(KnowledgeChunk.id > cursor)
        page_ids = list((await session.scalars(page_query)).all())
        if not page_ids:
            break
        cursor = page_ids[-1]
        existing = set(
            (
                await vector_session.scalars(
                    existing_sql, {"job": job.id, "ids": page_ids}
                )
            ).all()
        )
        for chunk_id in page_ids:
            if chunk_id not in existing:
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


async def remaining(
    session: AsyncSession, job: ReembeddingJob, limit: int
) -> list[tuple[uuid.UUID, str]]:
    """按固定顺序读取尚无目标向量的原文。Args: session, job, limit。"""
    client = milvus_client_of(session)
    if client is not None:
        return await milvus_remaining(session, client, job, limit)
    if is_split_vector(session):
        return await _split_remaining(session, job, limit)
    statement = text("""
        SELECT c.id, c.text FROM knowledge.kb_chunks c
        JOIN knowledge.kb_documents d ON d.id=c.document_id
        WHERE c.base_id=:base
          AND d.source_revision_state IS DISTINCT FROM 'historical'
        AND NOT EXISTS (
          SELECT 1 FROM knowledge.kb_generation_embeddings e
          WHERE e.generation_id=:job AND e.chunk_id=c.id
        ) ORDER BY c.id LIMIT :limit
    """)
    result = await session.execute(
        vector_statement(statement, job.target_dimensions),
        {"base": job.base_id, "job": job.id, "limit": limit},
    )
    return [(identity, body) for identity, body in result.tuples()]


async def put_vectors(
    session: AsyncSession,
    generation: uuid.UUID,
    rows: Sequence[tuple[uuid.UUID, list[float]]],
) -> None:
    """写入一批代次向量。Args: session, generation, rows。"""
    if not rows:
        return
    client = milvus_client_of(session)
    if client is not None:
        await milvus_put_vectors(client, generation, rows)
        return
    statement = text("""
        INSERT INTO knowledge.kb_generation_embeddings
            (generation_id,chunk_id,embedding)
        VALUES(:generation,:chunk,CAST(:vector AS knowledge.vector))
        ON CONFLICT(generation_id,chunk_id)
            DO UPDATE SET embedding=EXCLUDED.embedding
    """)
    await vector_session_of(session).execute(
        vector_statement(statement, len(rows[0][1])),
        [
            {
                "generation": generation,
                "chunk": chunk,
                "vector": literal(vector),
            }
            for chunk, vector in rows
        ],
    )


async def count_vectors(
    session: AsyncSession, identity: uuid.UUID, dimensions: int = 0
) -> int:
    """读取目标代次实际写入量。Args: session, identity, dimensions。"""
    client = milvus_client_of(session)
    if client is not None:
        return await milvus_count_vectors(client, identity, dimensions)
    statement = text(
        "SELECT count(*) FROM knowledge.kb_generation_embeddings "
        "WHERE generation_id=:id"
    )
    answer = await vector_session_of(session).scalar(
        vector_statement(statement, dimensions), {"id": identity}
    )
    return int(answer or 0)


async def sweep(session: AsyncSession, limit: int) -> int:
    """分批移除未发布的失败、已取消或已替换代次的向量。Args: session, limit。"""
    client = milvus_client_of(session)
    if client is not None:
        return await milvus_sweep(session, client, limit)
    if is_split_vector(session):
        return await _sweep_split(session, limit)
    legacy = await _sweep_layout(session, limit, limit, 0)
    wide = await _sweep_layout(
        session,
        limit - legacy[0],
        limit - legacy[1],
        WIDE_EMBEDDING_DIMENSIONS,
    )
    return sum(legacy) + sum(wide)


async def _sweep_split_stage(
    session: AsyncSession,
    vector_session: AsyncSession,
    *,
    dimensions: int,
    stage_quota: int,
) -> int:
    """分库模式下先查独立向量库过期暂存文档，再核对状态并批量清理。

    Args: session, vector_session, dimensions, stage_quota。
    """
    if stage_quota <= 0:
        return 0
    aged_docs = list(
        (
            await vector_session.scalars(
                vector_statement(
                    text(
                        "SELECT DISTINCT document_id "
                        "FROM knowledge.kb_ingest_vectors "
                        "WHERE created_at < now() - interval '1 hour' "
                        "LIMIT 200"
                    ),
                    dimensions,
                )
            )
        ).all()
    )
    if not aged_docs:
        return 0
    finished_docs = list(
        (
            await session.scalars(
                select(KnowledgeDocument.id).where(
                    KnowledgeDocument.id.in_(aged_docs),
                    KnowledgeDocument.status.in_(("ready", "failed")),
                )
            )
        ).all()
    )
    if not finished_docs:
        return 0
    stage_sql = text("""
        DELETE FROM knowledge.kb_ingest_vectors s
        USING (
          SELECT document_id, attempt, ordinal
          FROM knowledge.kb_ingest_vectors
          WHERE document_id = ANY(CAST(:docs AS uuid[]))
            AND created_at < now() - interval '1 hour'
          LIMIT :limit FOR UPDATE SKIP LOCKED
        ) old
        WHERE (s.document_id, s.attempt, s.ordinal) =
              (old.document_id, old.attempt, old.ordinal)
        RETURNING s.ordinal
    """)
    rows = await vector_session.execute(
        vector_statement(stage_sql, dimensions),
        {"docs": finished_docs, "limit": stage_quota},
    )
    return len(rows.all())


async def _sweep_split(session: AsyncSession, limit: int) -> int:
    """分库模式下分别按代次与过期暂存文档定向清理向量库残余。

    Args: session, limit。
    """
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
    vector_session = vector_session_of(session)
    removed_gen = 0
    removed_stage = 0
    for dimensions in (0, WIDE_EMBEDDING_DIMENSIONS):
        gen_quota = max(0, limit - removed_gen)
        if stale_generations and gen_quota > 0:
            gen_sql = text("""
                DELETE FROM knowledge.kb_generation_embeddings e
                USING (
                  SELECT generation_id, chunk_id
                  FROM knowledge.kb_generation_embeddings
                  WHERE generation_id = ANY(CAST(:generations AS uuid[]))
                  LIMIT :limit FOR UPDATE SKIP LOCKED
                ) old
                WHERE e.generation_id = old.generation_id
                  AND e.chunk_id = old.chunk_id
                RETURNING e.chunk_id
            """)
            rows = await vector_session.execute(
                vector_statement(gen_sql, dimensions),
                {"generations": stale_generations, "limit": gen_quota},
            )
            removed_gen += len(rows.all())
        removed_stage += await _sweep_split_stage(
            session,
            vector_session,
            dimensions=dimensions,
            stage_quota=max(0, limit - removed_stage),
        )
    return removed_gen + removed_stage


async def _sweep_layout(
    session: AsyncSession,
    generation_limit: int,
    staging_limit: int,
    dimensions: int,
) -> tuple[int, int]:
    """分别按限额清理同一向量布局的代次和暂存。

    Args: session, generation_limit, staging_limit, dimensions。
    """
    generations = text("""
        DELETE FROM knowledge.kb_generation_embeddings e
        USING (
          SELECT v.generation_id,v.chunk_id
          FROM knowledge.kb_generation_embeddings v
          JOIN knowledge.kb_reembeddings j ON v.generation_id=j.id
          JOIN knowledge.kb_bases b ON b.id=j.base_id
          WHERE j.status IN ('failed','cancelled','succeeded')
            AND b.active_embedding_generation_id IS DISTINCT FROM j.id
          LIMIT :limit FOR UPDATE OF v SKIP LOCKED
        ) old
        WHERE e.generation_id=old.generation_id AND e.chunk_id=old.chunk_id
        RETURNING e.chunk_id
    """)
    rows = await session.execute(
        vector_statement(generations, dimensions),
        {"limit": generation_limit},
    )
    staging = text("""
        DELETE FROM knowledge.kb_ingest_vectors s USING (
            SELECT t.document_id, t.attempt, t.ordinal
            FROM knowledge.kb_ingest_vectors t
            JOIN knowledge.kb_documents d ON d.id=t.document_id
            WHERE d.status IN ('ready','failed')
              AND t.created_at < now() - interval '1 hour'
            LIMIT :limit FOR UPDATE OF t SKIP LOCKED
        ) old
        WHERE (s.document_id,s.attempt,s.ordinal) =
              (old.document_id,old.attempt,old.ordinal) RETURNING s.ordinal
    """)
    temporary = await session.execute(
        vector_statement(staging, dimensions),
        {"limit": staging_limit},
    )
    return len(rows.all()), len(temporary.all())


async def complete_deferred_documents(
    session: AsyncSession, base_id: uuid.UUID
) -> None:
    """切换时完成已经解析并有全量目标向量的文档。Args: session, base_id。"""
    await session.execute(
        update(KnowledgeDocument)
        .where(
            KnowledgeDocument.base_id == base_id,
            KnowledgeDocument.status == "failed",
            KnowledgeDocument.embedding_deferred.is_(True),
            KnowledgeDocument.source_revision_state.is_distinct_from(
                "historical"
            ),
        )
        .values(
            status="ready",
            embedding_deferred=False,
            failure_reason="",
            ready_at=utc_now(),
            updated_at=utc_now(),
        )
    )
    await content_lock.bump_content_revision(session, (base_id,))


async def deferred_are_writable(
    session: AsyncSession, base_id: uuid.UUID
) -> bool:
    """已拿库锁时不等待其他写者占用的文档。Args: session, base_id。"""
    wanted = list(
        (
            await session.scalars(
                select(KnowledgeDocument.id).where(
                    KnowledgeDocument.base_id == base_id,
                    KnowledgeDocument.status == "failed",
                    KnowledgeDocument.embedding_deferred.is_(True),
                    KnowledgeDocument.source_revision_state.is_distinct_from(
                        "historical"
                    ),
                )
            )
        ).all()
    )
    if not wanted:
        return True
    locked = list(
        (
            await session.scalars(
                lock_rows(
                    select(KnowledgeDocument.id)
                    .where(KnowledgeDocument.id.in_(wanted))
                    .order_by(KnowledgeDocument.id),
                    dialect_name=dialect_name_of(session),
                    mode=RowLockMode.NO_KEY_UPDATE,
                    is_skip_locked=True,
                )
            )
        ).all()
    )
    return len(locked) == len(wanted)


async def chunks_are_referenceable(
    session: AsyncSession, base_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> bool:
    """在插入向量外键前非阻塞核对本批所有块。Args: session, base_id, ids。"""
    if not ids:
        return True
    locked = (
        await session.scalars(
            lock_rows(
                select(KnowledgeChunk.id)
                .where(
                    KnowledgeChunk.base_id == base_id,
                    KnowledgeChunk.id.in_(ids),
                )
                .order_by(KnowledgeChunk.id),
                dialect_name=dialect_name_of(session),
                mode=RowLockMode.KEY_SHARED,
                is_skip_locked=True,
            )
        )
    ).all()
    return len(locked) == len(ids)

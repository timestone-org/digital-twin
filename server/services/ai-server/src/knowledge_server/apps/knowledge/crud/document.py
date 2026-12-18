"""文档行的数据访问。只做查询与写入，**不提交**。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, cast

from sqlalchemy import Select, Update, delete, func, select, text, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud import content_lock
from knowledge_server.apps.knowledge.models import KnowledgeDocument


@dataclass(frozen=True)
class DocumentWrite:
    """登记一份文档要的那几样。"""

    document_id: uuid.UUID
    base_id: uuid.UUID
    source_id: uuid.UUID
    external_ref: str
    title: str
    media_type: str
    object_key: str
    byte_size: int
    content_hash: str
    ingest_generation: uuid.UUID | None = None
    source_revision_state: str | None = None


async def insert_document(session: AsyncSession, write: DocumentWrite) -> None:
    """落一行文档。

    ⚠ 撞 `(base_id, content_hash)` 唯一键时**让它抛**，由 service 层翻成
    「这份内容已经在库里了」。悄悄忽略的话，用户以为传成功了，而界面上
    永远等不到那份新文档——它压根没有新的一行。

    Args: session, write。
    """
    await content_lock.base(session, write.base_id)
    session.add(
        KnowledgeDocument(
            id=write.document_id,
            base_id=write.base_id,
            source_id=write.source_id,
            external_ref=write.external_ref,
            title=write.title,
            media_type=write.media_type,
            object_key=write.object_key,
            byte_size=write.byte_size,
            content_hash=write.content_hash,
            ingest_generation=write.ingest_generation,
            source_revision_state=write.source_revision_state,
        )
    )
    await session.flush()


async def get_document(
    session: AsyncSession, document_id: uuid.UUID
) -> KnowledgeDocument | None:
    """按 id 取一份文档。

    Args: session, document_id。
    """
    found = await session.execute(
        select(KnowledgeDocument).where(KnowledgeDocument.id == document_id)
    )
    return found.scalar_one_or_none()


def _filtered(
    base_id: uuid.UUID, status: str
) -> Select[tuple[KnowledgeDocument]]:
    query = select(KnowledgeDocument).where(
        KnowledgeDocument.base_id == base_id,
        func.coalesce(KnowledgeDocument.source_revision_state, "current")
        == "current",
    )
    return (
        query if not status else query.where(KnowledgeDocument.status == status)
    )


async def has_documents(session: AsyncSession, base_id: uuid.UUID) -> bool:
    """确认库是否有当前文档，包括尚未完成摄取的文档。Args: session, base_id。"""
    rows = await session.execute(select(_filtered(base_id, "").exists()))
    return rows.scalar_one()


async def counts_by_base(
    session: AsyncSession, base_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """这几个库各有几份文档。

    ⚠ 一次查完再按库分组，**不逐个库查**：库清单一页十来个，逐个查就是十来个
    往返，而这一格只是列表上的一行字。

    ⚠ 一份文档都没有的库**不在回表里**：调用方拿 0 兜底。让 SQL 去补零要多
    一次外连接，而调用方本来就得处理「这个库不在表里」。

    Args: session, base_ids。
    """
    if not base_ids:
        return {}
    rows = await session.execute(
        select(KnowledgeDocument.base_id, func.count())
        .where(
            KnowledgeDocument.base_id.in_(base_ids),
            func.coalesce(KnowledgeDocument.source_revision_state, "current")
            == "current",
        )
        .group_by(KnowledgeDocument.base_id)
    )
    return {base_id: int(count) for base_id, count in rows.all()}


async def ready_summaries_by_base(
    session: AsyncSession,
    base_ids: Sequence[uuid.UUID],
    *,
    preview_limit: int = 10,
) -> dict[uuid.UUID, tuple[int, tuple[str, ...]]]:
    """一次查询多个库的已就绪文档数与最新标题预览，避免 N+1。

    Args: session, base_ids, preview_limit（每库最多回几篇标题）。
    """
    if not base_ids:
        return {}
    rows = await session.execute(
        text("""
            WITH ready_docs AS (
                SELECT base_id, title,
                       row_number() OVER (
                           PARTITION BY base_id
                           ORDER BY created_at DESC, id DESC
                       ) AS rn,
                       count(*) OVER (PARTITION BY base_id) AS total_count
                FROM knowledge.kb_documents
                WHERE base_id = ANY(CAST(:base_ids AS uuid[]))
                  AND status = 'ready'
                  AND coalesce(source_revision_state, 'current') = 'current'
            )
            SELECT base_id, total_count, title
            FROM ready_docs
            WHERE rn <= :preview_limit
            ORDER BY base_id, rn
            """),
        {"base_ids": list(base_ids), "preview_limit": max(1, preview_limit)},
    )
    totals: dict[uuid.UUID, int] = {}
    titles: dict[uuid.UUID, list[str]] = {}
    for base_id, total_count, title in rows.all():
        totals[base_id] = int(total_count)
        titles.setdefault(base_id, []).append(str(title))
    return {
        base_id: (totals[base_id], tuple(titles.get(base_id, ())))
        for base_id in totals
    }


async def list_documents(
    session: AsyncSession,
    base_id: uuid.UUID,
    status: str,
    window: tuple[int, int],
) -> tuple[list[KnowledgeDocument], int]:
    """列一页文档与总数。

    Args: session, base_id, status（空串即不筛）, window（offset, limit）。
    """
    offset, limit = window
    rows = await session.execute(
        _filtered(base_id, status)
        .order_by(KnowledgeDocument.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    total = await session.execute(
        select(func.count()).select_from(_filtered(base_id, status).subquery())
    )
    return (list(rows.scalars()), int(total.scalar_one()))


async def mark_status(
    session: AsyncSession,
    document_id: uuid.UUID,
    status: str,
    reason: str = "",
) -> int:
    """把一份文档推到下一个状态。

    ⚠ 回的是**改动行数**，调用方要看它：0 说明这一行已经不在了（被人删了），
    而那时接着往下走会把块写进一个没有属主的文档里。

    Args: session, document_id, status, reason（失败原因，成功时空串）。
    """
    await content_lock.document(session, document_id)
    done = await session.execute(_status_update(document_id, status, reason))
    # AsyncSession.execute 静态返回 Result，DML 在运行时返回 CursorResult。
    return max(0, cast("CursorResult[Any]", done).rowcount)


def _status_update(document_id: uuid.UUID, status: str, reason: str) -> Update:
    return (
        update(KnowledgeDocument)
        .where(
            KnowledgeDocument.id == document_id,
            KnowledgeDocument.source_revision_state.is_distinct_from(
                "historical"
            ),
        )
        .values(status=status, failure_reason=reason)
    )


async def mark_ingest_status(
    session: AsyncSession,
    document_id: uuid.UUID,
    generation: uuid.UUID | None,
    status: Literal["chunking", "failed"],
    reason: str = "",
) -> bool:
    """推进当前摄取期次的在途文档。

    Args: session, document_id, generation, status, reason。
    """
    await content_lock.document(session, document_id)
    previous = (
        ("parsing",)
        if status == "chunking"
        else ("pending", "parsing", "chunking", "embedding", "indexing")
    )
    done = await session.execute(
        _status_update(document_id, status, reason).where(
            KnowledgeDocument.ingest_generation.is_not_distinct_from(
                generation
            ),
            KnowledgeDocument.status.in_(previous),
        )
    )
    # AsyncSession.execute 静态返回 Result，DML 在运行时返回 CursorResult。
    return cast("CursorResult[Any]", done).rowcount == 1


async def claim_ingest(
    session: AsyncSession,
    document_id: uuid.UUID,
    generation: uuid.UUID | None,
) -> KnowledgeDocument | None:
    """原子认领当前 generation 的非终态文档并推进 parsing。

    Args: session, document_id, generation（None 只兼容存量 v1 消息）。
    """
    await content_lock.document(session, document_id)
    statement = (
        update(KnowledgeDocument)
        .where(
            KnowledgeDocument.id == document_id,
            KnowledgeDocument.status.not_in(("ready", "failed")),
            KnowledgeDocument.source_revision_state.is_distinct_from(
                "historical"
            ),
        )
        .values(status="parsing", failure_reason="")
        .returning(KnowledgeDocument)
    )
    if generation is None:
        statement = statement.where(
            KnowledgeDocument.ingest_generation.is_(None)
        )
    else:
        statement = statement.where(
            KnowledgeDocument.ingest_generation == generation
        )
    found = await session.execute(statement)
    return found.scalar_one_or_none()


async def mark_deferred(
    session: AsyncSession,
    document_id: uuid.UUID,
    generation: uuid.UUID | None,
    reason: str,
) -> int:
    """这一期次此刻跑不了：从 parsing 退回 pending，并写明在等什么。

    ⚠ 只退本期次、且只退 parsing：用户在这期间点过「重新解析」的话，行上已是
    新期次，旧消息不该把它拨回去。

    Args: session, document_id, generation, reason（给人看的一句）。
    """
    await content_lock.document(session, document_id)
    statement = (
        update(KnowledgeDocument)
        .where(
            KnowledgeDocument.id == document_id,
            KnowledgeDocument.status == "parsing",
        )
        .values(status="pending", failure_reason=reason)
    )
    statement = statement.where(
        KnowledgeDocument.ingest_generation.is_(None)
        if generation is None
        else KnowledgeDocument.ingest_generation == generation
    )
    done = await session.execute(statement)
    return max(0, cast("CursorResult[Any]", done).rowcount)


async def mark_requeued(
    session: AsyncSession,
    document_id: uuid.UUID,
    generation: uuid.UUID | None,
) -> int:
    """仅待投递或终态可开启新 generation；处理中不被旧请求打断。

    Args: session, document_id, generation。
    """
    await content_lock.document(session, document_id)
    done = await session.execute(
        update(KnowledgeDocument)
        .where(
            KnowledgeDocument.id == document_id,
            KnowledgeDocument.status.in_(("pending", "ready", "failed")),
            KnowledgeDocument.source_revision_state.is_distinct_from(
                "historical"
            ),
        )
        .values(
            status="pending",
            failure_reason="",
            ready_at=None,
            ingest_generation=generation,
        )
    )
    return max(0, cast("CursorResult[Any]", done).rowcount)


async def mark_ready(
    session: AsyncSession,
    document_id: uuid.UUID,
    chunk_count: int,
    ready_at: datetime,
) -> int:
    """收尾：置 ready 并记下切了几块。

    Args: session, document_id, chunk_count, ready_at。
    """
    await content_lock.document(session, document_id)
    done = await session.execute(
        update(KnowledgeDocument)
        .where(KnowledgeDocument.id == document_id)
        .values(
            status="ready",
            embedding_deferred=False,
            failure_reason="",
            chunk_count=chunk_count,
            ready_at=ready_at,
        )
    )
    # cast 的理由 —— DML 的 execute 运行期返回 CursorResult，而 AsyncSession
    # 的静态签名只承诺 Result，`rowcount` 在后者上不存在
    return max(0, cast("CursorResult[Any]", done).rowcount)


async def delete_document(session: AsyncSession, document_id: uuid.UUID) -> int:
    """删一份文档。它的块与块向量随外键级联。

    Args: session, document_id。
    """
    await content_lock.document(session, document_id)
    done = await session.execute(
        delete(KnowledgeDocument).where(KnowledgeDocument.id == document_id)
    )
    # cast 的理由 —— DML 的 execute 运行期返回 CursorResult，而 AsyncSession
    # 的静态签名只承诺 Result，`rowcount` 在后者上不存在
    return max(0, cast("CursorResult[Any]", done).rowcount)


async def owned_object_keys(
    session: AsyncSession, keys: Sequence[str]
) -> set[str]:
    """核对已提交文档引用的原件键。Args: session, keys。"""
    found = await session.execute(
        select(KnowledgeDocument.object_key).where(
            KnowledgeDocument.object_key.in_(keys)
        )
    )
    return set(found.scalars())


async def has_content_hash(
    session: AsyncSession, base_id: uuid.UUID, digest: str
) -> bool:
    """确认唯一键冲突确实来自重复正文。Args: session, base_id, digest。"""
    found = await session.execute(
        select(KnowledgeDocument.id)
        .where(
            KnowledgeDocument.base_id == base_id,
            KnowledgeDocument.content_hash == digest,
        )
        .limit(1)
    )
    return found.scalar_one_or_none() is not None

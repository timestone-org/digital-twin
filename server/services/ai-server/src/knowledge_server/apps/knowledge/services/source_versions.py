"""管理来源记录与对应文档版本的登记及切换。"""

from dataclasses import dataclass, replace
from datetime import timedelta

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud import source_records as records
from knowledge_server.apps.knowledge.errors import SourceSyncConflict
from knowledge_server.apps.knowledge.models import (
    KnowledgeDocument,
    KnowledgeSourceRecord,
)
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow


@dataclass(frozen=True)
class SourceItem:
    """表示待登记的单条来源记录及其文档写入信息。"""

    record_key: str
    write: crud.document.DocumentWrite


@dataclass(frozen=True)
class Registration:
    """表示来源记录登记后的变更状态及待入队文档。"""

    is_changed: bool
    queued: KnowledgeDocument | None


async def _stored(
    session: AsyncSession, write: crud.document.DocumentWrite
) -> tuple[KnowledgeDocument, bool]:
    """查询已有或新登记的来源文档记录。

    Args: session, write。
    """
    found = await records.by_hash(session, write.base_id, write.content_hash)
    if found is not None:
        return found, False
    try:
        async with session.begin_nested():
            await crud.document.insert_document(
                session, replace(write, source_revision_state="pending")
            )
    except IntegrityError:
        other = await records.by_hash(
            session, write.base_id, write.content_hash
        )
        if other is None:
            raise
        return other, False
    new = await crud.document.get_document(session, write.document_id)
    if new is None:
        raise RuntimeError("新登记的文档不存在")
    return new, True


def _needs_requeue(document: KnowledgeDocument, grace: timedelta) -> bool:
    """判断已有文档是否失败或待摄取超时，需要重新入队。

    Args: document, grace。
    """
    is_stalled = (
        document.status == "pending" and document.updated_at <= utcnow() - grace
    )
    return document.status == "failed" or is_stalled


async def _resume_pending(
    session: AsyncSession, document: KnowledgeDocument, grace: timedelta
) -> Registration:
    """对失败或超时的现有来源文档重新安排摄取。

    Args: session, document, grace。
    """
    if not _needs_requeue(document, grace):
        return Registration(False, None)
    if not await records.lock_documents(session, {document.id}):
        raise SourceSyncConflict("来源原文正在修改，请重新同步")
    generation = uuid7()
    if not await crud.document.mark_requeued(session, document.id, generation):
        return Registration(False, None)
    await session.refresh(document)
    return Registration(False, document)


async def observe(
    session: AsyncSession, item: SourceItem, grace: timedelta
) -> Registration:
    """登记原始记录身份并保留已发布的版本。Args: session, item, grace。"""
    write = item.write
    record = await records.claim(session, write.source_id, item.record_key)
    if record.record_key != item.record_key:
        raise SourceSyncConflict("上游记录标识无法唯一确认，请检查来源")
    document, is_new = await _stored(session, write)
    existing = record.current_document_id
    pending = record.pending_document_id
    if (pending is None and existing == document.id) or (
        pending == document.id and document.status != "ready"
    ):
        return await _resume_pending(session, document, grace)
    touched = {
        value for value in (existing, pending, document.id) if value is not None
    }
    if not await records.lock_documents(session, touched):
        raise SourceSyncConflict("来源原文正在修改，请重新同步")
    if (
        document.source_revision_state is None
        and document.source_id == write.source_id
    ):
        document.source_revision_state = "current"
    should_queue = await _select_version(
        session, record, document, grace, is_new=is_new
    )
    await session.flush()
    if (
        record.pending_document_id is not None
        and document.status == "ready"
        and not await records.publish_ready(session, write.base_id, document.id)
    ):
        raise SourceSyncConflict("来源原文正在修改，请重新同步")
    await records.refresh_visibility(session, touched)
    return Registration(
        is_new or existing is not None,
        document if is_new or should_queue else None,
    )


async def _select_version(
    session: AsyncSession,
    record: KnowledgeSourceRecord,
    document: KnowledgeDocument,
    grace: timedelta,
    *,
    is_new: bool,
) -> bool:
    """确定记录的当前或候选文档版本并标记是否需要重新摄取。

    Args: session, record, document, grace, is_new。
    """
    should_reindex = (
        document.status == "ready"
        and document.source_revision_state in ("historical", "pending")
        and not await records.has_current_vectors(session, document)
    )
    should_requeue = not is_new and _needs_requeue(document, grace)
    if should_reindex or should_requeue:
        document.status = "pending"
        document.ingest_generation = uuid7()
        document.failure_reason = ""
        document.ready_at = None
        document.updated_at = utcnow()
    if should_reindex:
        record.pending_document_id = document.id
    elif record.current_document_id in (None, document.id):
        record.current_document_id = document.id
        record.pending_document_id = None
    else:
        record.pending_document_id = document.id
    return should_reindex or should_requeue

"""接续处理已就绪待发布或投递中断的来源版本与孤立上传文档。"""

import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import bindparam, exists, literal, or_, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud import source_records
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeDocument,
    KnowledgeSourceRecord,
)
from knowledge_server.apps.knowledge.services import document_service
from lib.db import RowLockMode, dialect_name_of, lock_rows
from lib.stream import GroupIdleCheck, StreamGroup, StreamLike
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow

type Sessions = Callable[[], AbstractAsyncContextManager[AsyncSession]]


@dataclass(frozen=True)
class SourceVersionRecovery:
    """负责接续待发布、待重投来源版本及孤立上传文档的恢复器。"""

    sessions: Sessions
    stream: StreamLike
    target: StreamGroup
    pending_grace_s: float
    regular_target: StreamGroup | None = None
    is_generation_enabled: bool = False

    async def run_one(self) -> bool:
        """尝试接续处理一条待发布、待重投来源文档或孤立上传文档。"""
        cutoff = utcnow() - timedelta(seconds=self.pending_grace_s)
        if await self._recover_source(cutoff):
            return True
        return await self._recover_upload(cutoff)

    async def _recover_source(self, cutoff: datetime) -> bool:
        """尝试接续处理一条待发布或超时待重投的来源版本文档。Args: cutoff。"""
        async with self.sessions() as session:
            candidate = await _claim_source_candidate(session, cutoff)
            if candidate is None:
                return False
            _, identity = candidate
            if not await source_records.lock_documents(session, {identity}):
                return False
            doc = await session.get(
                KnowledgeDocument, identity, populate_existing=True
            )
            if doc is None:
                return False
            if (
                doc.status == "ready"
                and await source_records.has_current_vectors(session, doc)
            ):
                return await self._publish(session, doc)
            if doc.status != "ready" and (
                doc.status != "pending" or doc.updated_at >= cutoff
            ):
                return False
            return await self._redispatch(session, doc, self.target, uuid7())

    async def _recover_upload(self, cutoff: datetime) -> bool:
        """在常规队列空闲时重投超时未入队的普通上传文档。Args: cutoff。"""
        if self.regular_target is None or not isinstance(
            self.stream, GroupIdleCheck
        ):
            return False
        if not await self.stream.is_group_idle(self.regular_target):
            return False
        async with self.sessions() as session:
            candidate = await _claim_upload_candidate(session, cutoff)
            if candidate is None:
                return False
            _, identity = candidate
            if not await source_records.lock_documents(session, {identity}):
                return False
            doc = await session.get(
                KnowledgeDocument, identity, populate_existing=True
            )
            if (
                doc is None
                or doc.status != "pending"
                or doc.source_revision_state is not None
                or doc.updated_at >= cutoff
            ):
                return False
            generation = (
                uuid7() if self.is_generation_enabled else doc.ingest_generation
            )
            return await self._redispatch(
                session, doc, self.regular_target, generation
            )

    async def _publish(
        self, session: AsyncSession, document: KnowledgeDocument
    ) -> bool:
        """尝试发布已就绪的来源文档版本。

        Args: session, document。
        """
        async with session.begin_nested() as publishing:
            published = await source_records.publish_ready(
                session, document.base_id, document.id
            )
            if not published:
                await publishing.rollback()
        return published

    async def _redispatch(
        self,
        session: AsyncSession,
        document: KnowledgeDocument,
        target: StreamGroup,
        generation: uuid.UUID | None,
    ) -> bool:
        """重新投递待摄取文档任务至指定消费流。

        Args: session, document, target, generation。
        """
        if not await crud.document.mark_requeued(
            session, document.id, generation, is_locked=True
        ):
            return False
        await session.refresh(document)
        document_service.queue_ingest(
            session,
            self.stream,
            target,
            document_service.document_out(document),
            generation,
        )
        return True


async def _claim_source_candidate(
    session: AsyncSession, cutoff: datetime
) -> tuple[uuid.UUID, uuid.UUID] | None:
    """按方言选取并锁定一条待发布或超时待重投的来源文档候选。

    Args: session, cutoff。
    """
    dialect_name = dialect_name_of(session)
    ready_sub = (
        select(
            KnowledgeDocument.base_id.label("base_id"),
            KnowledgeDocument.id.label("doc_id"),
            literal(0).label("priority"),
        )
        .select_from(KnowledgeSourceRecord)
        .join(
            KnowledgeDocument,
            KnowledgeDocument.id == KnowledgeSourceRecord.pending_document_id,
        )
        .where(
            KnowledgeSourceRecord.pending_document_id.is_not(None),
            KnowledgeDocument.status == "ready",
        )
        .order_by(KnowledgeSourceRecord.pending_document_id)
        .limit(32)
        .subquery("ready_candidates")
    )
    linked = exists(
        select(KnowledgeSourceRecord.id).where(
            or_(
                KnowledgeSourceRecord.pending_document_id
                == KnowledgeDocument.id,
                KnowledgeSourceRecord.current_document_id
                == KnowledgeDocument.id,
            )
        )
    )
    stale_sub = (
        select(
            KnowledgeDocument.base_id.label("base_id"),
            KnowledgeDocument.id.label("doc_id"),
            literal(1).label("priority"),
        )
        .select_from(KnowledgeDocument)
        .where(
            KnowledgeDocument.status == "pending",
            KnowledgeDocument.updated_at < bindparam("cutoff"),
            or_(
                KnowledgeDocument.source_revision_state.in_(
                    ("pending", "current")
                ),
                linked,
            ),
        )
        .order_by(KnowledgeDocument.updated_at, KnowledgeDocument.id)
        .limit(32)
        .subquery("stale_candidates")
    )
    candidates = union_all(
        select(ready_sub.c.base_id, ready_sub.c.doc_id, ready_sub.c.priority),
        select(stale_sub.c.base_id, stale_sub.c.doc_id, stale_sub.c.priority),
    ).subquery("candidates")
    stmt = lock_rows(
        select(KnowledgeBase.id, candidates.c.doc_id)
        .select_from(candidates)
        .join(KnowledgeBase, KnowledgeBase.id == candidates.c.base_id)
        .order_by(candidates.c.priority, candidates.c.doc_id)
        .limit(1),
        dialect_name=dialect_name,
        mode=RowLockMode.NO_KEY_UPDATE,
        is_skip_locked=True,
        of=KnowledgeBase,
    )
    found = (
        (await session.execute(stmt, {"cutoff": cutoff})).tuples().one_or_none()
    )
    return None if found is None else (found[0], found[1])


async def _claim_upload_candidate(
    session: AsyncSession, cutoff: datetime
) -> tuple[uuid.UUID, uuid.UUID] | None:
    """按方言选取并锁定一条超时未入队的普通上传文档候选。

    Args: session, cutoff。
    """
    dialect_name = dialect_name_of(session)
    linked = exists(
        select(KnowledgeSourceRecord.id).where(
            or_(
                KnowledgeSourceRecord.pending_document_id
                == KnowledgeDocument.id,
                KnowledgeSourceRecord.current_document_id
                == KnowledgeDocument.id,
            )
        )
    )
    stmt = lock_rows(
        select(KnowledgeBase.id, KnowledgeDocument.id)
        .select_from(KnowledgeDocument)
        .join(KnowledgeBase, KnowledgeBase.id == KnowledgeDocument.base_id)
        .where(
            KnowledgeDocument.status == "pending",
            KnowledgeDocument.updated_at < bindparam("cutoff"),
            KnowledgeDocument.source_revision_state.is_(None),
            ~linked,
        )
        .order_by(KnowledgeDocument.updated_at, KnowledgeDocument.id)
        .limit(1),
        dialect_name=dialect_name,
        mode=RowLockMode.NO_KEY_UPDATE,
        is_skip_locked=True,
        of=KnowledgeBase,
    )
    found = (
        (await session.execute(stmt, {"cutoff": cutoff})).tuples().one_or_none()
    )
    return None if found is None else (found[0], found[1])

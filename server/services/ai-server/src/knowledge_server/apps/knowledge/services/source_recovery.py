"""接续处理已就绪待发布或投递中断的来源版本与孤立上传文档。"""

import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud import source_records
from knowledge_server.apps.knowledge.models import KnowledgeDocument
from knowledge_server.apps.knowledge.services import document_service
from lib.stream import GroupIdleCheck, StreamGroup, StreamLike
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow

type Sessions = Callable[[], AbstractAsyncContextManager[AsyncSession]]

# 候选待恢复来源文档查询
_RECLAIM = text("""
    WITH ready AS MATERIALIZED (
        SELECT d.base_id,d.id FROM knowledge.kb_source_records r
        JOIN knowledge.kb_documents d ON d.id=r.pending_document_id
        WHERE r.pending_document_id IS NOT NULL AND d.status='ready'
        ORDER BY r.pending_document_id LIMIT 32
    ), stale AS MATERIALIZED (
        SELECT d.base_id,d.id FROM knowledge.kb_documents d
        WHERE d.status='pending' AND d.updated_at < :cutoff
          AND (
            d.source_revision_state IN ('pending','current')
            OR EXISTS (
              SELECT FROM knowledge.kb_source_records r
              WHERE r.pending_document_id = d.id
                 OR r.current_document_id = d.id
            )
          )
        ORDER BY d.updated_at,d.id LIMIT 32
    ), candidates AS (
        SELECT base_id,id,0 AS priority FROM ready
        UNION ALL SELECT base_id,id,1 FROM stale
    )
    SELECT b.id,c.id FROM candidates c
    JOIN knowledge.kb_bases b ON b.id=c.base_id
    ORDER BY c.priority,c.id LIMIT 1 FOR NO KEY UPDATE OF b SKIP LOCKED
""")

# 候选孤立待处理上传文档查询
_RECLAIM_UPLOAD = text("""
    SELECT b.id,d.id FROM knowledge.kb_documents d
    JOIN knowledge.kb_bases b ON b.id=d.base_id
    WHERE d.status='pending' AND d.updated_at < :cutoff
      AND d.source_revision_state IS NULL
      AND NOT EXISTS (
        SELECT FROM knowledge.kb_source_records r
        WHERE r.pending_document_id = d.id
           OR r.current_document_id = d.id
      )
    ORDER BY d.updated_at,d.id LIMIT 1
    FOR NO KEY UPDATE OF b SKIP LOCKED
""")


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
            rows = await session.execute(_RECLAIM, {"cutoff": cutoff})
            candidate = rows.tuples().one_or_none()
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
            rows = await session.execute(_RECLAIM_UPLOAD, {"cutoff": cutoff})
            candidate = rows.tuples().one_or_none()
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
            session, document.id, generation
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

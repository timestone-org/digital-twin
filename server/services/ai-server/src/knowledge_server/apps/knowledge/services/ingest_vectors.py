"""协调文档分块、图片与已核验向量的发布及重嵌流程。"""

import uuid
from collections.abc import AsyncGenerator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.crud import ingest_vectors as vectors
from knowledge_server.apps.knowledge.crud import reembedding as jobs
from knowledge_server.apps.knowledge.crud import source_records
from knowledge_server.apps.knowledge.errors import (
    IngestFailed,
    RecordedIngestFailure,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeChunk,
    KnowledgeDocument,
)
from knowledge_server.apps.knowledge.services import ingest_figures
from knowledge_server.apps.knowledge.services.chunking import Chunk
from knowledge_server.apps.knowledge.services.embedding import (
    Embedder,
    EmbeddingSpace,
    EmbeddingUnavailable,
    SnapshotEmbedder,
    space,
)
from knowledge_server.apps.knowledge.services.embedding.space import model_label
from knowledge_server.apps.knowledge.services.parsing import ParsedDocument
from lib.logging import get_logger
from lib.objectstore import ObjectStore
from lib.utils.ids import uuid7
from llmcore.errors import ModelRejected, ModelUnavailable

Sessions = ingest_figures.Sessions
type _PublicationResult = Literal["ready", "skipped"]
type _DeferralResult = Literal["retained", "needs_content", "skipped"]
_logger = get_logger("knowledge.ingest")


@dataclass(frozen=True)
class Source:
    """待发布文档及其摄取期次标识。"""

    base: uuid.UUID
    document: uuid.UUID
    generation: uuid.UUID | None


@dataclass(frozen=True)
class _Batch:
    """单次向量发布尝试的上下文快照。"""

    source: Source
    attempt: uuid.UUID
    expected: EmbeddingSpace
    content_revision: int


@dataclass(frozen=True)
class Publisher:
    """协调文档分块、图片与向量的发布与重嵌。"""

    sessions: Sessions
    embedder: Embedder
    batch_size: int
    store: ObjectStore | None

    async def publish_chunks(
        self, source: Source, chunks: Sequence[Chunk], parsed: ParsedDocument
    ) -> _PublicationResult:
        """发布新解析的文档分块、图片与向量。Args: source, chunks, parsed。"""
        if not await self._begin(source, "chunking"):
            return "skipped"
        figures: ingest_figures.PreparedFigures | None = None
        try:
            async with _verified(
                self.sessions, source, self.embedder, chunks, self.batch_size
            ) as batch:
                figures = await self._figures_of(source, parsed)
                async with self.sessions() as session:
                    await _publish_document(
                        session, batch, self.embedder, chunks, figures
                    )
        except EmbeddingUnavailable as error:
            if not await self._retain_parsed(
                source, chunks, parsed, figures, str(error)
            ):
                return "skipped"
            raise RecordedIngestFailure(str(error)) from error
        return "ready"

    async def rebuild(
        self, source: Source, expected_count: int
    ) -> _PublicationResult:
        """基于既有分块重建文档向量索引。Args: source, expected_count。"""
        if not await self._begin(source, "parsing"):
            return "skipped"
        try:
            await _reindex_saved(
                self.sessions,
                source,
                self.embedder,
                self.batch_size,
                expected_count,
            )
        except EmbeddingUnavailable as error:
            async with self.sessions() as session:
                await jobs.lock_base(session, source.base)
                document = await _locked_document(session, source, "embedding")
                if document is None:
                    return "skipped"
                _mark_deferred(document, str(error))
            raise RecordedIngestFailure(str(error)) from error
        return "ready"

    async def _begin(self, source: Source, status: str) -> bool:
        """校验并推进文档状态至向量处理阶段。Args: source, status。"""
        async with self.sessions() as session:
            await jobs.lock_base(session, source.base)
            document = await _locked_document(session, source, status)
            if document is None:
                return False
            document.status = "embedding"
            return True

    async def _figures_of(
        self, source: Source, parsed: ParsedDocument
    ) -> ingest_figures.PreparedFigures:
        """准备文档关联图片的上传元数据。Args: source, parsed。"""
        if self.store is None:
            return ingest_figures.PreparedFigures([], {})
        try:
            return await ingest_figures.prepare_figures(
                self.store, (source.base, source.document), parsed
            )
        except ingest_figures.FigureStoreFailed as error:
            raise IngestFailed(str(error)) from error

    async def _retain_parsed(
        self,
        source: Source,
        chunks: Sequence[Chunk],
        parsed: ParsedDocument,
        figures: ingest_figures.PreparedFigures | None,
        reason: str,
    ) -> bool:
        """向量暂不可用时保留已解析内容供后续重嵌。

        Args: source, chunks, parsed, figures, reason。
        """
        content = None if figures is None else (chunks, figures)
        async with self.sessions() as session:
            result = await _defer(session, source, reason, content)
        if result != "needs_content":
            return result == "retained"
        figures = await self._figures_of(source, parsed)
        async with self.sessions() as session:
            return (
                await _defer(session, source, reason, (chunks, figures))
                == "retained"
            )


async def _authorized(
    session: AsyncSession, source: Source, embedder: Embedder
) -> tuple[KnowledgeBase, SnapshotEmbedder]:
    """校验知识库可用性及嵌入空间一致性。Args: session, source, embedder。"""
    base = await jobs.lock_base(session, source.base)
    if base is None:
        raise EmbeddingUnavailable("知识库已删除")
    bound = space.for_base(base, embedder)
    if base.embedding_space_id:
        if bound is None:
            raise EmbeddingUnavailable(space.MISMATCH)
        return base, bound
    current = space.current(embedder)
    if current is None or not isinstance(embedder, SnapshotEmbedder):
        raise EmbeddingUnavailable(space.NO_MODEL)
    if await vectors.has_legacy_vectors(session, base.id):
        raise EmbeddingUnavailable(space.UNVERIFIED)
    if base.embedding_model is not None and (
        base.embedding_model != model_label(current.model)
        or base.dimensions != current.dimensions
    ):
        raise EmbeddingUnavailable(space.MISMATCH)
    return base, embedder


@asynccontextmanager
async def _attempt(
    sessions: Sessions, source: Source, embedder: Embedder
) -> AsyncGenerator[tuple[_Batch, SnapshotEmbedder]]:
    """创建发布尝试上下文并在退出时清理暂存。

    Args: sessions, source, embedder。
    """
    async with sessions() as session:
        base, actual = await _authorized(session, source, embedder)
        expected = actual.space
        if expected is None:
            raise EmbeddingUnavailable(space.NO_MODEL)
        if expected.dimensions != await jobs.index_dimensions(
            session, expected.dimensions
        ):
            raise EmbeddingUnavailable(
                "模型与数据库向量列的维数不符，已保留原文和可读索引"
            )
        batch = _Batch(source, uuid7(), expected, base.content_revision or 0)
    try:
        yield batch, actual
    finally:
        try:
            async with sessions() as session:
                await vectors.discard(
                    session,
                    source.document,
                    batch.attempt,
                    batch.expected.dimensions,
                )
        except Exception as error:
            _logger.warning(
                "ingest_vector_cleanup_failed",
                "暂存向量等待清理",
                reason=type(error).__name__,
            )


async def _stage_group(
    sessions: Sessions,
    batch: _Batch,
    encoder: SnapshotEmbedder,
    offset: int,
    texts: Sequence[str],
) -> None:
    """计算并暂存一批分块的向量。

    Args: sessions, batch, encoder, offset, texts。
    """
    expected = batch.expected
    try:
        answer = await encoder.embed_batch(texts)
    except (ModelRejected, ModelUnavailable) as error:
        raise EmbeddingUnavailable(
            f"嵌入模型 {expected.model}：{error.message}。"
            "可修复模型连接后重新解析，或用当前模型整库重嵌。"
        ) from error
    if (
        answer.identity != expected.identity
        or answer.model != expected.model
        or len(answer.vectors) != len(texts)
        or any(len(v) != expected.dimensions for v in answer.vectors)
    ):
        raise EmbeddingUnavailable(
            "本次摄取的嵌入空间或向量形状已变，原索引保留"
        )
    async with sessions() as session:
        await vectors.stage(
            session,
            batch.source.document,
            batch.attempt,
            offset,
            answer.vectors,
        )


@asynccontextmanager
async def _verified(
    sessions: Sessions,
    source: Source,
    embedder: Embedder,
    chunks: Sequence[Chunk],
    size: int,
) -> AsyncGenerator[_Batch]:
    """分批生成并核验文档分块向量。

    Args: sessions, source, embedder, chunks, size。
    """
    async with _attempt(sessions, source, embedder) as (batch, encoder):
        width = max(1, size)
        for at in range(0, len(chunks), width):
            await _stage_group(
                sessions,
                batch,
                encoder,
                at,
                [c.text for c in chunks[at : at + width]],
            )
        yield batch


async def _publish_document(
    session: AsyncSession,
    batch: _Batch,
    embedder: Embedder,
    chunks: Sequence[Chunk],
    figures: ingest_figures.PreparedFigures,
) -> None:
    """在事务内发布文档内容与已核验向量。

    Args: session, batch, embedder, chunks, figures。
    """
    base, _ = await _publication_target(session, batch, embedder)
    await _replace_source(session, batch.source, chunks, figures)
    await _publish_index(session, batch, base, len(chunks))


async def _publication_target(
    session: AsyncSession, batch: _Batch, embedder: Embedder
) -> tuple[KnowledgeBase, KnowledgeDocument]:
    """锁定并校验待发布的知识库与文档。Args: session, batch, embedder。"""
    source = batch.source
    base, actual = await _authorized(session, source, embedder)
    doc = await _locked_document(session, source, "embedding")
    if doc is None:
        raise EmbeddingUnavailable("文档已删除或已由新的摄取任务接管")
    if actual.space != batch.expected:
        raise EmbeddingUnavailable(space.MISMATCH)
    return base, doc


async def _locked_document(
    session: AsyncSession, source: Source, status: str
) -> KnowledgeDocument | None:
    """按期次与状态锁定有效文档记录。Args: session, source, status。"""
    doc = await session.get(
        KnowledgeDocument,
        source.document,
        with_for_update=True,
        populate_existing=True,
    )
    if (
        doc is None
        or doc.base_id != source.base
        or doc.ingest_generation != source.generation
        or doc.status != status
        or doc.source_revision_state == "historical"
    ):
        return None
    return doc


async def _publish_index(
    session: AsyncSession,
    batch: _Batch,
    base: KnowledgeBase,
    expected_count: int,
) -> None:
    """提交暂存向量并将文档标记为就绪。

    Args: session, batch, base, expected_count。
    """
    source = batch.source
    count = await vectors.write_staged_vectors(
        session,
        source.base,
        source.document,
        batch.attempt,
        vectors.VectorTarget(
            base.active_embedding_generation_id,
            space.tag(batch.expected.identity),
            batch.expected.dimensions,
        ),
    )
    if count != expected_count:
        raise EmbeddingUnavailable("文档暂存向量不完整，原索引保留")
    base.embedding_space_id = batch.expected.identity
    base.embedding_model = model_label(batch.expected.model)
    base.dimensions = batch.expected.dimensions
    await crud.document.mark_ready(
        session, source.document, count, datetime.now(UTC)
    )
    if not await source_records.publish_ready(
        session, source.base, source.document
    ):
        raise EmbeddingUnavailable("来源原文正在修改，先保留当前版本")


async def _defer(
    session: AsyncSession,
    source: Source,
    reason: str,
    content: tuple[Sequence[Chunk], ingest_figures.PreparedFigures] | None,
) -> _DeferralResult:
    """保留既有分块或暂存首次解析内容以延期重嵌。

    Args: session, source, reason, content。
    """
    await jobs.lock_base(session, source.base)
    doc = await _locked_document(session, source, "embedding")
    if doc is None:
        return "skipped"
    count = await session.scalar(
        select(func.count())
        .select_from(KnowledgeChunk)
        .where(KnowledgeChunk.document_id == doc.id)
    )
    if not count:
        if content is None:
            return "needs_content"
        chunks, figures = content
        count = await _replace_source(session, source, chunks, figures)
    doc.chunk_count = count
    _mark_deferred(doc, reason)
    return "retained"


def _mark_deferred(doc: KnowledgeDocument, reason: str) -> None:
    """将文档标记为延期嵌入失败状态。Args: doc, reason。"""
    doc.embedding_deferred = True
    doc.status = "failed"
    doc.failure_reason = reason


async def _replace_source(
    session: AsyncSession,
    source: Source,
    chunks: Sequence[Chunk],
    figures: ingest_figures.PreparedFigures,
) -> int:
    """更新文档图片、分块及其关联关系。

    Args: session, source, chunks, figures。
    """
    ids = await ingest_figures.persist_figures(
        session, (source.base, source.document), figures
    )
    chunk_ids = await crud.chunk.replace_chunks(
        session, source.base, source.document, chunks
    )
    await crud.figure.link_figures(
        session, ingest_figures.links_of(chunks, chunk_ids, ids)
    )
    return len(chunk_ids)


async def _reindex_saved(
    sessions: Sessions,
    source: Source,
    embedder: Embedder,
    size: int,
    expected_count: int,
) -> None:
    """按既有分块重算并发布向量索引。

    Args: sessions, source, embedder, size, expected_count。
    """
    async with _attempt(sessions, source, embedder) as (batch, encoder):
        offset = 0
        while offset < expected_count:
            async with sessions() as session:
                rows = (
                    await session.execute(
                        select(KnowledgeChunk.ordinal, KnowledgeChunk.text)
                        .where(
                            KnowledgeChunk.document_id == source.document,
                            KnowledgeChunk.ordinal >= offset,
                        )
                        .order_by(KnowledgeChunk.ordinal)
                        .limit(min(max(1, size), expected_count - offset))
                    )
                ).all()
            if not rows:
                raise EmbeddingUnavailable("现有原文块不完整，已保留当前版本")
            if any(row.ordinal != offset + i for i, row in enumerate(rows)):
                raise EmbeddingUnavailable(
                    "现有原文块的序号不完整，已保留当前版本"
                )
            await _stage_group(
                sessions, batch, encoder, offset, [row.text for row in rows]
            )
            offset += len(rows)
        async with sessions() as session:
            base, document = await _publication_target(session, batch, embedder)
            if (
                offset != document.chunk_count
                or (base.content_revision or 0) != batch.content_revision
            ):
                raise EmbeddingUnavailable(
                    "原文在重建本版本时发生变化，请重新同步"
                )
            await _publish_index(session, batch, base, offset)

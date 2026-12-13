"""单文档重新摄取出现换档时保留可读块，未认证文本可由整库重嵌恢复。"""

import uuid
from collections.abc import Sequence
from dataclasses import replace

import pytest
from integration.conftest import DbStack
from integration.test_ingest_pipeline import (
    BODY,
    _deps,
    _pair,
    _seeded,
    _Source,
)
from integration.test_reembedding_worker import (
    LocalEmbedder,
    Sessions,
    local_space,
    unchanged,
)
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeChunk,
    KnowledgeDocument,
)
from knowledge_server.apps.knowledge.schemas.reembedding import (
    ReembeddingStartIn,
)
from knowledge_server.apps.knowledge.services import (
    ingest_pipeline,
    reembedding,
)
from knowledge_server.apps.knowledge.services.embedding.space import tag
from knowledge_server.apps.knowledge.services.indexing import (
    PgVectorIndex,
    VectorQuery,
)
from knowledge_server.apps.knowledge.services.ingest_pipeline import (
    IngestFailed,
    ingest,
)
from knowledge_server.apps.knowledge.services.parsing import (
    Figure,
    ParsedDocument,
    RawItem,
    parse_local,
)
from knowledge_server.apps.knowledge.services.reembedding_worker import (
    ReembeddingSteps,
)
from knowledge_server.settings import API_PREFIX
from lib.objectstore import ObjectStoreError
from lib.testing import FakeObjectStore
from llmcore.embedding_snapshot import EmbeddingBatch
from llmcore.errors import ModelRejected, ModelUnavailable

pytestmark = pytest.mark.requires_postgres


class Switching(LocalEmbedder):
    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        served = await super().embed_batch(texts)
        self.space = local_space(self.dimensions, "b")
        return served


class UnwritableFigures(FakeObjectStore):
    def __init__(self) -> None:
        super().__init__()
        self.attempts: list[str] = []

    async def put_bytes(
        self, key: str, data: bytes, *, content_type: str
    ) -> None:
        del data, content_type
        self.attempts.append(key)
        raise ObjectStoreError("图片存储不可写")


def _parse_replacement(raw: RawItem) -> ParsedDocument:
    return replace(
        parse_local(raw),
        figures=(Figure("replacement", b"replacement", "image/png"),),
    )


@pytest.mark.parametrize(
    "error",
    [ModelUnavailable("连不上模型端点"), ModelRejected("模型端点拒绝了凭据")],
)
async def test_failed_embedding_keeps_first_parse_for_reembedding(
    db_sessions: Sessions, db_dimensions: int, error: Exception
) -> None:
    class Offline(LocalEmbedder):
        async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
            assert texts
            raise error

    base, doc_id = await _seeded(db_sessions)
    deps = _deps(
        _Source(BODY.encode()), Offline(db_dimensions), _pair(db_dimensions)
    )
    try:
        with pytest.raises(IngestFailed, match=str(error)):
            await ingest(db_sessions, deps, doc_id)
        async with db_sessions() as session:
            doc = await session.get(KnowledgeDocument, doc_id)
            assert doc is not None
            assert doc.embedding_deferred
            assert doc.status == "failed"
            assert doc.chunk_count > 0
            assert doc.chunk_count == len(await _chunk_ids(session, doc_id))
        await _restore_library(
            db_sessions, base, doc_id, LocalEmbedder(db_dimensions)
        )
    finally:
        deps.pool.shutdown()


@pytest.mark.parametrize("is_rebuilding", [False, True])
async def test_failed_replacement_preserves_text_index_and_citations(
    db_stack: DbStack,
    db_sessions: Sessions,
    db_dimensions: int,
    monkeypatch: pytest.MonkeyPatch,
    is_rebuilding: bool,
) -> None:
    base_id, doc_id = await _seeded(db_sessions)
    stable = LocalEmbedder(db_dimensions)
    deps = replace(
        _deps(_Source(BODY.encode()), stable, _pair(db_dimensions)),
        batch_size=1,
    )
    try:
        assert await ingest(db_sessions, deps, doc_id) == "ready"
        async with db_sessions() as session:
            old = await _chunk_ids(session, doc_id)
            doc = await session.get(KnowledgeDocument, doc_id)
            assert doc is not None
            doc.status = "pending"
            if is_rebuilding:
                doc.source_revision_state = "current"
        quote_url = f"{API_PREFIX}/knowledge-bases/{base_id}/chunks/{old[0]}"
        quote = await _quote(db_stack, quote_url)
        original_index = await _vector_hits(db_sessions, base_id, stable)
        assert set(original_index) == set(old)
        store = UnwritableFigures()
        monkeypatch.setattr(ingest_pipeline, "parse_local", _parse_replacement)
        with pytest.raises(IngestFailed, match="空间"):
            await ingest(
                db_sessions,
                replace(
                    deps,
                    embedder=Switching(db_dimensions),
                    sources=(_Source(BODY.replace("65", "70").encode()),),
                    store=store,
                ),
                doc_id,
            )
        assert store.attempts == []
        assert (
            await _vector_hits(db_sessions, base_id, stable) == original_index
        )
        assert await _quote(db_stack, quote_url) == quote
        await _assert_deferred(db_sessions, doc_id, old)
        await _restore_library(db_sessions, base_id, doc_id, stable)
    finally:
        deps.pool.shutdown()


async def _vector_hits(
    sessions: Sessions, base_id: uuid.UUID, embedder: LocalEmbedder
) -> dict[uuid.UUID, float]:
    assert embedder.space is not None
    query = VectorQuery(
        base_id=base_id,
        model_tag=tag(embedder.space.identity),
        vector=(await embedder.embed(["旧原文"]))[0],
        limit=16,
    )
    async with sessions() as session:
        hits = await PgVectorIndex(embedder.dimensions).search(session, query)
    return {hit.chunk_id: hit.score for hit in hits}


async def _quote(db_stack: DbStack, url: str) -> object:
    response = await db_stack.client.get(url)
    assert response.status_code == 200
    return response.json()["data"]


async def test_failed_final_publication_rolls_back_chunks_and_vectors(
    db_stack: DbStack, db_sessions: Sessions, db_dimensions: int
) -> None:
    base_id, doc_id = await _seeded(db_sessions)
    embedder = LocalEmbedder(db_dimensions)
    deps = _deps(_Source(BODY.encode()), embedder, _pair(db_dimensions))
    try:
        assert await ingest(db_sessions, deps, doc_id) == "ready"
        index = await _vector_hits(db_sessions, base_id, embedder)
        async with db_sessions() as session:
            old = await _chunk_ids(session, doc_id)
            doc = await session.get(KnowledgeDocument, doc_id)
            assert doc is not None
            doc.status = "pending"
            await session.execute(text("""
                CREATE FUNCTION pg_temp.skip_ingest_vector() RETURNS trigger
                LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$
                """))
            await session.execute(text("""
                CREATE TRIGGER skip_ingest_vector BEFORE INSERT
                ON knowledge.kb_chunk_embeddings FOR EACH ROW
                EXECUTE FUNCTION pg_temp.skip_ingest_vector()
                """))
        quote_url = f"{API_PREFIX}/knowledge-bases/{base_id}/chunks/{old[0]}"
        quote = await _quote(db_stack, quote_url)
        replacement = _Source(BODY.replace("65", "70").encode())
        with pytest.raises(IngestFailed, match="暂存向量不完整"):
            await ingest(
                db_sessions, replace(deps, sources=(replacement,)), doc_id
            )
        assert await _vector_hits(db_sessions, base_id, embedder) == index
        assert await _quote(db_stack, quote_url) == quote
        await _assert_deferred(db_sessions, doc_id, old)
    finally:
        deps.pool.shutdown()


async def _assert_deferred(
    sessions: Sessions, doc_id: uuid.UUID, original: Sequence[uuid.UUID]
) -> None:
    async with sessions() as session:
        assert await _chunk_ids(session, doc_id) == original
        doc = await session.get(KnowledgeDocument, doc_id)
        assert doc is not None
        assert doc.embedding_deferred is True
        assert doc.status == "failed"
        assert (
            await session.scalar(
                text(
                    "SELECT count(*) FROM knowledge.kb_ingest_vectors "
                    "WHERE document_id=:id"
                ),
                {"id": doc_id},
            )
            == 0
        )


async def _restore_library(
    db_sessions: Sessions,
    base_id: uuid.UUID,
    doc_id: uuid.UUID,
    stable: LocalEmbedder,
) -> None:
    space = local_space(stable.dimensions)
    async with db_sessions() as session:
        preview = await reembedding.preview(session, base_id, space)
        assert preview.can_start
        start = reembedding.StartRequest(
            base_id,
            uuid.uuid4(),
            "release",
            ReembeddingStartIn(
                target_space_id=space.identity,
                expected_revision=preview.content_revision,
            ),
        )
        job = await reembedding.start(session, start, space)
    worker = ReembeddingSteps(db_sessions, stable, unchanged, 32)
    await worker.run_one()
    await worker.run_one()
    async with db_sessions() as session:
        base = await session.get(KnowledgeBase, base_id)
        assert base is not None
        assert base.active_embedding_generation_id == job.id
        doc = await session.get(KnowledgeDocument, doc_id)
        assert doc is not None
        assert doc.status == "ready"
        assert doc.embedding_deferred is False


async def _chunk_ids(
    session: AsyncSession, doc_id: uuid.UUID
) -> Sequence[uuid.UUID]:
    return (
        await session.scalars(
            select(KnowledgeChunk.id)
            .where(KnowledgeChunk.document_id == doc_id)
            .order_by(KnowledgeChunk.ordinal)
        )
    ).all()


async def test_incompatible_physical_width_is_deferred_before_a_model_call(
    db_sessions: Sessions, db_dimensions: int
) -> None:
    _, document = await _seeded(db_sessions)
    calls: list[int] = []

    class WrongWidth(LocalEmbedder):
        async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
            calls.append(len(texts))
            return await super().embed_batch(texts)

    model = WrongWidth(db_dimensions + 1)
    deps = _deps(_Source(BODY.encode()), model, _pair(db_dimensions))
    try:
        with pytest.raises(IngestFailed, match="维数"):
            await ingest(db_sessions, deps, document)
    finally:
        deps.pool.shutdown()
    assert calls == []
    async with db_sessions() as session:
        doc = await session.get(KnowledgeDocument, document)
        assert doc is not None
        assert doc.embedding_deferred
        assert doc.chunk_count > 0

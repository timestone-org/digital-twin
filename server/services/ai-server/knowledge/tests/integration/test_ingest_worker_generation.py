"""摄取失败回写与文档期次隔离的 PostgreSQL 用例。"""

import uuid
from collections.abc import Sequence

import pytest
from integration.test_ingest_worker import (
    _consumer,
    _Database,
    _document,
    _Embedder,
    _entry,
    _status,
    _Stream,
)
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.services import ingest_queue, ingest_worker
from knowledge_server.apps.knowledge.services.ingest_pipeline import (
    IngestDeps,
    IngestFailed,
    Sessions,
)
from llmcore.embedding_snapshot import EmbeddingBatch
from llmcore.errors import ModelUnavailable

pytestmark = pytest.mark.requires_postgres


async def _requeue_and_claim(
    sessions: Sessions, identity: uuid.UUID, generation: uuid.UUID | None
) -> None:
    """重新入队并认领指定期次的文档摄取任务。

    Args: sessions, identity, generation。
    """
    async with sessions() as session:
        document = await crud.document.get_document(session, identity)
        assert document is not None
        assert document.embedding_deferred is True
        assert await crud.document.mark_requeued(session, identity, generation)
        assert await crud.document.claim_ingest(session, identity, generation)


@pytest.mark.parametrize("is_legacy", [False, True])
async def test_recorded_embedding_failure_cannot_overwrite_a_new_claim(
    db_sessions: Sessions,
    db_dimensions: int,
    monkeypatch: pytest.MonkeyPatch,
    is_legacy: bool,
) -> None:
    """验证旧期次嵌入失败回写不会覆盖新认领任务。

    Args: db_sessions, db_dimensions, monkeypatch, is_legacy。
    """
    document_id = await _document(db_sessions)
    old_generation = None if is_legacy else uuid.uuid4()
    new_generation = None if is_legacy else uuid.uuid4()
    async with db_sessions() as session:
        await crud.document.mark_requeued(session, document_id, old_generation)
    run_ingest = ingest_worker.ingest

    async def fail_embedding(
        model: _Embedder, texts: Sequence[str]
    ) -> EmbeddingBatch:
        """模拟嵌入端点不可用。Args: model, texts。"""
        assert texts
        assert model.can_embed
        raise ModelUnavailable("嵌入端点不可用")

    async def requeue_after_failure(
        sessions: Sessions,
        deps: IngestDeps,
        identity: uuid.UUID,
        generation: uuid.UUID | None = None,
    ) -> str:
        """在摄取失败后模拟新期次重排与认领。

        Args: sessions, deps, identity, generation。
        """
        try:
            return await run_ingest(sessions, deps, identity, generation)
        except IngestFailed:
            await _requeue_and_claim(sessions, identity, new_generation)
            raise

    monkeypatch.setattr(_Embedder, "embed_batch", fail_embedding)
    monkeypatch.setattr(ingest_worker, "ingest", requeue_after_failure)
    stream = _Stream()
    consumer = _consumer(stream, _Database(db_sessions), "ok", db_dimensions)
    message = ingest_queue.new_message(
        document_id, uuid.uuid4(), old_generation
    )
    await consumer._handle(_entry(message.to_fields()))
    assert stream.acked == ["1-0"]
    assert await _status(db_sessions, document_id) == "parsing"


async def test_claim_timeout_records_failure_for_the_pending_document(
    db_sessions: Sessions, db_dimensions: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证认领超时会将待处理文档标记为失败。

    Args: db_sessions, db_dimensions, monkeypatch。
    """
    document_id = await _document(db_sessions)

    async def time_out(
        session: AsyncSession, identity: uuid.UUID, generation: uuid.UUID | None
    ) -> None:
        """模拟认领超时。Args: session, identity, generation。"""
        del session, identity, generation
        raise TimeoutError

    monkeypatch.setattr(crud.document, "claim_ingest", time_out)
    stream = _Stream()
    consumer = _consumer(stream, _Database(db_sessions), "ok", db_dimensions)
    message = ingest_queue.new_message(document_id, uuid.uuid4(), None)
    await consumer._handle(_entry(message.to_fields()))
    assert stream.acked == ["1-0"]
    assert await _status(db_sessions, document_id) == "failed"

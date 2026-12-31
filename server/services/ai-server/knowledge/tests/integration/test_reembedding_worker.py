"""真实 pgvector 上的分批构建、取消、冲突及整库切换。"""

import asyncio
import uuid
from collections.abc import Callable, Sequence

import pytest
from integration.conftest import CommittingSession
from integration.test_ingest_pipeline import _seeded
from sqlalchemy import select, text

from knowledge_server.apps.knowledge.crud import reembedding as jobs
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeChunk,
    KnowledgeDocument,
    ReembeddingAudit,
)
from knowledge_server.apps.knowledge.schemas.reembedding import (
    ReembeddingStartIn,
)
from knowledge_server.apps.knowledge.services import reembedding
from knowledge_server.apps.knowledge.services.embedding import EmbeddingSpace
from knowledge_server.apps.knowledge.services.reembedding_worker import (
    ReembeddingSteps,
)
from llmcore.embedding_snapshot import EmbeddingBatch, embedding_identity

pytestmark = pytest.mark.requires_postgres
Sessions = Callable[[], CommittingSession]


def local_space(dimensions: int, provider: str = "a") -> EmbeddingSpace:
    """构造本地测试用嵌入空间描述。Args: dimensions, provider。"""
    name = "同名本地模型"
    return EmbeddingSpace(
        embedding_identity("http://local-fixture", name, dimensions, provider),
        name,
        dimensions,
    )


class LocalEmbedder:
    """返回固定维数向量的本地嵌入桩实现。"""

    id = "local"
    model = "同名本地模型"
    max_input_tokens = 128
    can_embed = True
    failure = False

    def __init__(self, dimensions: int):
        """初始化嵌入桩维数与默认空间。Args: dimensions。"""
        self.dimensions = dimensions
        self.space: EmbeddingSpace | None = local_space(dimensions)

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """为输入文本列表生成固定维数向量。Args: texts。"""
        return [[1.0] + [0.0] * (self.dimensions - 1) for _ in texts]

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """批量生成带空间标识的嵌入结果。Args: texts。"""
        if self.failure:
            raise RuntimeError("synthetic")
        assert self.space is not None
        return EmbeddingBatch(
            self.space.identity, self.space.model, await self.embed(texts)
        )


async def unchanged() -> None:
    """表示空心跳回调。"""


async def corpus(
    sessions: Sessions,
) -> tuple[uuid.UUID, uuid.UUID, list[uuid.UUID]]:
    """准备包含三个分块的就绪知识库文档。Args: sessions。"""
    base, document = await _seeded(sessions)
    async with sessions() as session:
        doc = await session.get(KnowledgeDocument, document)
        assert doc is not None
        doc.status = "ready"
        doc.chunk_count = 3
        chunks = [
            KnowledgeChunk(
                base_id=base,
                document_id=document,
                ordinal=n,
                text="原文" + str(n),
            )
            for n in range(3)
        ]
        session.add_all(chunks)
        await session.flush()
        result = [c.id for c in chunks]
    return base, document, result


async def start_job(
    sessions: Sessions,
    base: uuid.UUID,
    actor: uuid.UUID,
    target: EmbeddingSpace,
):
    """预览并启动整库重嵌任务。Args: sessions, base, actor, target。"""
    async with sessions() as session:
        info = await reembedding.preview(session, base, target)
        assert info.can_start
        assert info.total_chunks == 3
        return await reembedding.start(
            session,
            reembedding.StartRequest(
                base,
                actor,
                str(uuid.uuid4()),
                ReembeddingStartIn(
                    target_space_id=target.identity,
                    expected_revision=info.content_revision,
                ),
            ),
            target,
        )


@pytest.mark.parametrize(
    "outcome", ["success", "failure", "cancel", "edit", "switch"]
)
async def test_only_a_complete_unchanged_target_is_published(
    db_sessions: Sessions, db_dimensions: int, outcome: str
) -> None:
    """验证仅完整且未被修改的目标重嵌任务才会发布。

    Args: db_sessions, db_dimensions, outcome。
    """
    base, doc, chunk_ids = await corpus(db_sessions)
    actor = uuid.uuid4()
    space = local_space(db_dimensions)
    job = await start_job(db_sessions, base, actor, space)
    embedder = LocalEmbedder(db_dimensions)
    worker = ReembeddingSteps(db_sessions, embedder, unchanged, 2)
    assert await worker.run_one()
    async with db_sessions() as session:
        row = await session.get(KnowledgeBase, base)
        assert row is not None
        assert row.active_embedding_generation_id is None
        assert await jobs.count_vectors(session, job.id) == 2
        if outcome == "cancel":
            await reembedding.cancel(session, base, job.id, actor)
        if outcome == "edit":
            current = await session.get(KnowledgeChunk, chunk_ids[0])
            assert current is not None
            current.text = "手动更新的原文"
    if outcome == "switch":
        embedder.space = local_space(db_dimensions, "b")
    embedder.failure = outcome == "failure"
    await worker.run_one()
    if outcome == "success":
        await worker.run_one()
    await _assert_published(db_sessions, base, doc, job.id, outcome)


async def _assert_published(
    db_sessions: Sessions,
    base: uuid.UUID,
    doc: uuid.UUID,
    job_id: uuid.UUID,
    outcome: str,
) -> None:
    """校验重嵌任务终态、发布指针与审计记录。

    Args: db_sessions, base, doc, job_id, outcome。
    """
    async with db_sessions() as session:
        current = await reembedding.read(session, base, job_id)
        stored = await session.get(KnowledgeBase, base)
        assert stored is not None
        if outcome == "success":
            assert current.status == "succeeded"
            assert current.completed_chunks == 3
            assert stored.active_embedding_generation_id == job_id
            assert (
                stored.embedding_space_id
                == local_space(stored.dimensions or 0).identity
            )
        else:
            assert current.status == (
                "cancelled" if outcome == "cancel" else "failed"
            )
            assert stored.active_embedding_generation_id is None
        assert (
            len(
                (
                    await session.scalars(
                        select(KnowledgeChunk).where(
                            KnowledgeChunk.document_id == doc
                        )
                    )
                ).all()
            )
            == 3
        )
        audit = (
            await session.scalars(
                select(ReembeddingAudit.action).where(
                    ReembeddingAudit.job_id == job_id
                )
            )
        ).all()
        assert set(audit) == {"requested", current.status}


@pytest.mark.parametrize("interruption", ["cancel", "edit", "replace-worker"])
async def test_late_model_reply_cannot_publish_after_losing_authority(
    db_sessions: Sessions, db_dimensions: int, interruption: str
) -> None:
    """验证失权后的滞后模型响应无法发布重嵌结果。

    Args: db_sessions, db_dimensions, interruption。
    """
    base, _, ids = await corpus(db_sessions)
    actor = uuid.uuid4()
    job = await start_job(db_sessions, base, actor, local_space(db_dimensions))
    began, resume = asyncio.Event(), asyncio.Event()

    class Paused(LocalEmbedder):
        """在批量嵌入时暂停等待恢复信号的桩实现。"""

        async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
            """阻塞直到恢复信号触发后返回批次向量。Args: texts。"""
            began.set()
            await asyncio.wait_for(resume.wait(), 10)
            return await super().embed_batch(texts)

    first = asyncio.create_task(
        ReembeddingSteps(
            db_sessions, Paused(db_dimensions), unchanged, 4
        ).run_one()
    )
    try:
        await asyncio.wait_for(began.wait(), 10)
        other = ReembeddingSteps(
            db_sessions, LocalEmbedder(db_dimensions), unchanged, 4
        )
        assert not await other.run_one()
        async with db_sessions() as session:
            if interruption == "cancel":
                await reembedding.cancel(session, base, job.id, actor)
            elif interruption == "edit":
                chunk = await session.get(KnowledgeChunk, ids[0])
                assert chunk is not None
                chunk.text = "并发编辑的合成文本"
            else:
                await session.execute(
                    text(
                        "UPDATE knowledge.kb_reembeddings SET lease_expires_at="
                        "now()-interval '1 minute' WHERE id=:id"
                    ),
                    {"id": job.id},
                )
        if interruption == "replace-worker":
            await other.run_one()
            await other.run_one()
    finally:
        resume.set()
        await first
    await _assert_interruption(db_sessions, base, job.id, interruption)


async def _assert_interruption(
    db_sessions: Sessions, base: uuid.UUID, job_id: uuid.UUID, interruption: str
) -> None:
    """校验中断场景下的任务状态与向量计数。

    Args: db_sessions, base, job_id, interruption。
    """
    async with db_sessions() as session:
        final = await reembedding.read(session, base, job_id)
        assert (
            final.status
            == {
                "cancel": "cancelled",
                "edit": "failed",
                "replace-worker": "succeeded",
            }[interruption]
        )
        assert await jobs.count_vectors(session, job_id) == (
            3 if interruption == "replace-worker" else 0
        )

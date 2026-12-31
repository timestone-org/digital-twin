"""验证整库重嵌在 Milvus 与独立向量库下的幂等计数、切流与变更拦截契约。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator, Sequence
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import TypeVar, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy import DateTime, delete, literal, select
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement, TextClause
from unit.test_milvus_knowledge import (
    SeedOptions,
    milvus_session,
    new_milvus_client,
    seed_base_doc_chunks,
    sqlite_kb_db,
)

from knowledge_server.apps.knowledge.crud import reembedding as jobs
from knowledge_server.apps.knowledge.crud import source_records
from knowledge_server.apps.knowledge.crud.session_route import (
    MILVUS_CLIENT_KEY,
    VECTOR_SESSION_KEY,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeChunk,
    KnowledgeDocument,
    ReembeddingJob,
)
from knowledge_server.apps.knowledge.services.embedding import EmbeddingSpace
from knowledge_server.apps.knowledge.services.reembedding_worker import (
    MOVED,
    ReembeddingSteps,
)
from lib.db import AsyncMilvusClient
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow
from llmcore.embedding_snapshot import EmbeddingBatch, embedding_identity

TRACEPARENT = "00-" + "1" * 32 + "-" + "2" * 16 + "-01"  # 测试链路追踪头
TARGET_DIM = 8  # 测试目标向量维数
TARGET_MODEL = "embed-v2"  # 测试目标嵌入模型名
_StatementT = TypeVar("_StatementT")


@pytest.fixture(autouse=True)
def _sqlite_dialect_shims(monkeypatch: pytest.MonkeyPatch) -> None:
    """为内存 SQLite 会话提供实时时钟表达式与无锁语句透传适配。

    Args: monkeypatch。
    """

    def _sqlite_clock(_target: object) -> ColumnElement[datetime]:
        """返回与 SQLite 无时区时间列兼容的当前 UTC 时间字面量。

        Args: _target。
        """
        return literal(utcnow().replace(tzinfo=None), type_=DateTime())

    def _passthrough_lock(
        statement: _StatementT, **_kwargs: object
    ) -> _StatementT:
        """在单连接内存 SQLite 测试中直接透传查询语句。

        Args: statement, _kwargs。
        """
        return statement

    monkeypatch.setattr(jobs, "clock_now_expr", _sqlite_clock)
    monkeypatch.setattr(jobs, "lock_rows", _passthrough_lock)
    monkeypatch.setattr(source_records, "lock_rows", _passthrough_lock)


class _StubEmbedder:
    """返回固定维数确定性向量的重嵌测试嵌入桩。"""

    id = "stub"  # 测试嵌入器标识
    model = TARGET_MODEL  # 测试嵌入模型名称
    max_input_tokens = 256  # 测试最大输入词元数
    can_embed = True  # 测试嵌入能力可用标记

    def __init__(self, dimensions: int = TARGET_DIM) -> None:
        """初始化目标向量维数与嵌入空间描述。Args: dimensions。"""
        self.dimensions = dimensions
        identity = embedding_identity(
            "http://embed.test", TARGET_MODEL, dimensions, "provider-a"
        )
        self.space: EmbeddingSpace | None = EmbeddingSpace(
            identity, TARGET_MODEL, dimensions
        )

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """为输入文本列表生成固定维数向量。Args: texts。"""
        return [[0.25] * self.dimensions for _ in texts]

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """为输入文本批次返回固定维数的嵌入向量。Args: texts。"""
        assert self.space is not None
        return EmbeddingBatch(
            self.space.identity, self.space.model, await self.embed(texts)
        )


async def _noop_refresh() -> None:
    """空实现的模型目录刷新回调。"""


async def _create_running_job(
    session: AsyncSession,
    base: KnowledgeBase,
    space: EmbeddingSpace,
    *,
    total_documents: int,
    total_chunks: int,
) -> ReembeddingJob:
    """在关系库写入一条待执行整库重嵌任务。

    Args: session, base, space, total_documents, total_chunks。
    """
    job = ReembeddingJob(
        id=uuid7(),
        base_id=base.id,
        requested_by=uuid7(),
        request_key_hash=uuid.uuid4().hex * 2,
        target_space_id=space.identity,
        target_model=space.model,
        target_dimensions=space.dimensions,
        expected_revision=base.content_revision or 0,
        total_documents=total_documents,
        total_chunks=total_chunks,
        completed_chunks=0,
        status="pending",
        traceparent=TRACEPARENT,
    )
    session.add(job)
    await session.flush()
    return job


async def _expire_lease(session: AsyncSession, job_id: uuid.UUID) -> None:
    """将任务租约调为已过期以便下一轮重新认领。Args: session, job_id。"""
    row = await session.get(ReembeddingJob, job_id)
    assert row is not None
    row.lease_expires_at = utcnow().replace(tzinfo=None) - timedelta(seconds=10)
    await session.flush()


class _CommitFailure(RuntimeError):
    """用于模拟关系库提交瞬时失败的测试异常。"""


async def test_milvus_reembedding_recovers_after_first_batch_rollback() -> None:
    """验证首批写入 Milvus 后关系库回滚，后续批次仍幂等同步计数并成功切流。"""
    client, _ = new_milvus_client()
    embedder = _StubEmbedder()
    assert embedder.space is not None
    async with sqlite_kb_db() as (_, maker):
        async with milvus_session(maker, client) as session:
            base, _source, _doc, _chunks = await seed_base_doc_chunks(
                session, SeedOptions(texts=("甲段", "乙段", "丙段"))
            )
            job = await _create_running_job(
                session,
                base,
                embedder.space,
                total_documents=1,
                total_chunks=3,
            )

        commit_attempts = 0
        fail_on_write_attempt = 3

        @asynccontextmanager
        async def flaky_sessions() -> AsyncGenerator[AsyncSession]:
            """在第 3 次会话提交（首写回盘）时模拟关系库提交失败。"""
            nonlocal commit_attempts
            async with maker() as session:
                session.info[MILVUS_CLIENT_KEY] = client
                try:
                    yield session
                except Exception:
                    await session.rollback()
                    raise
                else:
                    commit_attempts += 1
                    if commit_attempts == fail_on_write_attempt:
                        await session.rollback()
                        raise _CommitFailure("relation commit lost")
                    await session.commit()

        steps = ReembeddingSteps(
            sessions=flaky_sessions,
            embedder=embedder,
            refresh=_noop_refresh,
            batch_size=2,
        )
        with pytest.raises(_CommitFailure):
            await steps.run_one()

        async with milvus_session(maker, client) as session:
            assert await jobs.count_vectors(session, job.id, TARGET_DIM) == 2
            stuck = await session.get(ReembeddingJob, job.id)
            assert stuck is not None
            assert stuck.completed_chunks == 0
            await _expire_lease(session, job.id)

        assert await steps.run_one() is True
        async with milvus_session(maker, client) as session:
            mid = await session.get(ReembeddingJob, job.id)
            assert mid is not None
            assert mid.completed_chunks == 3

        assert await steps.run_one() is True
        async with milvus_session(maker, client) as session:
            final_job = await session.get(ReembeddingJob, job.id)
            final_base = await session.get(KnowledgeBase, base.id)
            assert final_job is not None
            assert final_base is not None
            assert final_job.status == "succeeded"
            assert final_job.completed_chunks == 3
            assert final_base.active_embedding_generation_id == job.id
    await client.dispose()


async def test_milvus_reembedding_switches_after_last_batch_rollback() -> None:
    """验证末批全部写入 Milvus 后关系库回滚，下轮可直接校验并成功切流。"""
    client, _ = new_milvus_client()
    embedder = _StubEmbedder()
    assert embedder.space is not None
    async with sqlite_kb_db() as (_, maker):
        async with milvus_session(maker, client) as session:
            base, _source, _doc, _chunks = await seed_base_doc_chunks(
                session, SeedOptions(texts=("第一块", "第二块"))
            )
            job = await _create_running_job(
                session,
                base,
                embedder.space,
                total_documents=1,
                total_chunks=2,
            )

        commit_attempts = 0

        @asynccontextmanager
        async def flaky_sessions() -> AsyncGenerator[AsyncSession]:
            """在末批写入后的关系库提交时模拟回滚。"""
            nonlocal commit_attempts
            async with maker() as session:
                session.info[MILVUS_CLIENT_KEY] = client
                try:
                    yield session
                except Exception:
                    await session.rollback()
                    raise
                else:
                    commit_attempts += 1
                    if commit_attempts == 3:
                        await session.rollback()
                        raise _CommitFailure("last batch commit lost")
                    await session.commit()

        steps = ReembeddingSteps(
            sessions=flaky_sessions,
            embedder=embedder,
            refresh=_noop_refresh,
            batch_size=2,
        )
        with pytest.raises(_CommitFailure):
            await steps.run_one()

        async with milvus_session(maker, client) as session:
            assert await jobs.count_vectors(session, job.id, TARGET_DIM) == 2
            stuck = await session.get(ReembeddingJob, job.id)
            assert stuck is not None
            assert stuck.completed_chunks == 0
            await _expire_lease(session, job.id)

        assert await steps.run_one() is True
        async with milvus_session(maker, client) as session:
            final_job = await session.get(ReembeddingJob, job.id)
            final_base = await session.get(KnowledgeBase, base.id)
            assert final_job is not None
            assert final_base is not None
            assert final_job.status == "succeeded"
            assert final_job.error_message is None
            assert final_job.completed_chunks == 2
            assert final_base.active_embedding_generation_id == job.id
    await client.dispose()


async def test_milvus_reembedding_dedupes_overlapping_chunk_writes() -> None:
    """验证重叠写入同一批分块时进度计数按真实去重落盘数同步。"""
    client, _ = new_milvus_client()
    async with sqlite_kb_db() as (_, maker):
        async with milvus_session(maker, client) as session:
            base, _source, _doc, chunks = await seed_base_doc_chunks(
                session, SeedOptions(texts=("块一", "块二", "块三"))
            )
            ordered_ids = sorted(item.id for item in chunks)
            base_embedder = _StubEmbedder()
            assert base_embedder.space is not None
            job = await _create_running_job(
                session,
                base,
                base_embedder.space,
                total_documents=1,
                total_chunks=3,
            )

        class _OverlappingEmbedder(_StubEmbedder):
            """在返回向量前模拟同一批分块已由其他执行路径落盘的嵌入桩。"""

            async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
                """抢先落盘前两块向量并更新进度后返回本批向量。

                Args: texts。
                """
                async with milvus_session(maker, client) as peer_session:
                    await jobs.put_vectors(
                        peer_session,
                        job.id,
                        [
                            (ordered_ids[0], [0.1] * TARGET_DIM),
                            (ordered_ids[1], [0.2] * TARGET_DIM),
                        ],
                    )
                    peer_job = await peer_session.get(ReembeddingJob, job.id)
                    assert peer_job is not None
                    peer_job.completed_chunks = 2
                return await super().embed_batch(texts)

        @asynccontextmanager
        async def sessions() -> AsyncGenerator[AsyncSession]:
            """提供绑定 Milvus 客户端的提交会话。"""
            async with milvus_session(maker, client) as session:
                yield session

        steps = ReembeddingSteps(
            sessions=sessions,
            embedder=_OverlappingEmbedder(),
            refresh=_noop_refresh,
            batch_size=2,
        )
        assert await steps.run_one() is True
        async with milvus_session(maker, client) as session:
            updated = await session.get(ReembeddingJob, job.id)
            assert updated is not None
            assert updated.completed_chunks == 2
            assert updated.status == "running"
    await client.dispose()


async def test_milvus_reembedding_blocks_replaced_chunks_as_moved() -> None:
    """验证重嵌期间分块被删除并新增导致向量集合不一致时仍拦截为 MOVED。"""
    client, _ = new_milvus_client()
    embedder = _StubEmbedder()
    assert embedder.space is not None
    async with sqlite_kb_db() as (_, maker):
        async with milvus_session(maker, client) as session:
            base, _source, doc, chunks = await seed_base_doc_chunks(
                session, SeedOptions(texts=("旧块一", "旧块二"))
            )
            job = await _create_running_job(
                session,
                base,
                embedder.space,
                total_documents=1,
                total_chunks=2,
            )

        @asynccontextmanager
        async def sessions() -> AsyncGenerator[AsyncSession]:
            """提供绑定 Milvus 客户端的提交会话。"""
            async with milvus_session(maker, client) as session:
                yield session

        steps = ReembeddingSteps(
            sessions=sessions,
            embedder=embedder,
            refresh=_noop_refresh,
            batch_size=1,
        )
        assert await steps.run_one() is True
        embedded_first = min(chunks, key=lambda item: item.id)

        async with milvus_session(maker, client) as session:
            await session.execute(
                delete(KnowledgeChunk).where(
                    KnowledgeChunk.id == embedded_first.id
                )
            )
            replacement = KnowledgeChunk(
                id=uuid7(),
                base_id=base.id,
                document_id=doc.id,
                ordinal=9,
                text="替换块",
                locator_json={"page": 9},
            )
            session.add(replacement)
            stored_doc = await session.get(KnowledgeDocument, doc.id)
            assert stored_doc is not None
            stored_doc.chunk_count = 2

        assert await steps.run_one() is True
        assert await steps.run_one() is True
        async with milvus_session(maker, client) as session:
            final_job = await session.get(ReembeddingJob, job.id)
            final_base = await session.get(KnowledgeBase, base.id)
            assert final_job is not None
            assert final_base is not None
            assert final_job.status == "failed"
            assert final_job.error_message == MOVED
            assert final_job.completed_chunks <= final_job.total_chunks
            assert final_base.active_embedding_generation_id is None
    await client.dispose()


async def test_milvus_reembedding_blocks_as_moved_when_chunk_deleted() -> None:
    """验证重嵌期间库内分块减少时切流被严格拦截为 MOVED。"""
    client, _ = new_milvus_client()
    embedder = _StubEmbedder()
    assert embedder.space is not None
    async with sqlite_kb_db() as (_, maker):
        async with milvus_session(maker, client) as session:
            base, _source, doc, chunks = await seed_base_doc_chunks(
                session, SeedOptions(texts=("保留块", "待删块"))
            )
            job = await _create_running_job(
                session,
                base,
                embedder.space,
                total_documents=1,
                total_chunks=2,
            )

        @asynccontextmanager
        async def sessions() -> AsyncGenerator[AsyncSession]:
            """提供绑定 Milvus 客户端的提交会话。"""
            async with milvus_session(maker, client) as session:
                yield session

        steps = ReembeddingSteps(
            sessions=sessions,
            embedder=embedder,
            refresh=_noop_refresh,
            batch_size=1,
        )
        assert await steps.run_one() is True
        remaining_chunk = max(chunks, key=lambda item: item.id)

        async with milvus_session(maker, client) as session:
            await session.execute(
                delete(KnowledgeChunk).where(
                    KnowledgeChunk.id == remaining_chunk.id
                )
            )
            stored_doc = await session.get(KnowledgeDocument, doc.id)
            assert stored_doc is not None
            stored_doc.chunk_count = 1

        assert await steps.run_one() is True
        async with milvus_session(maker, client) as session:
            final_job = await session.get(ReembeddingJob, job.id)
            final_base = await session.get(KnowledgeBase, base.id)
            assert final_job is not None
            assert final_base is not None
            assert final_job.status == "failed"
            assert final_job.error_message == MOVED
            assert final_base.active_embedding_generation_id is None
    await client.dispose()


async def test_split_pg_remaining_detects_missing_early_chunk() -> None:
    """验证独立向量库模式按键集核对存在性，不因最大主键游标漏检较小缺失分块。"""
    early_id = uuid.UUID("00000000-0000-7000-8000-000000000001")
    late_id = uuid.UUID("00000000-0000-7000-8000-000000000009")

    class _FakeScalarResult:
        """返回预设向量库中已存在分块主键列表的标量结果替身。"""

        def __init__(self, ids: list[uuid.UUID]) -> None:
            """初始化已存在的分块主键列表。Args: ids。"""
            self._ids = ids

        def all(self) -> list[uuid.UUID]:
            """返回全部结果项。"""
            return list(self._ids)

    existing = {late_id}
    compiled_sql: list[str] = []

    async def _fake_scalar(
        statement: TextClause, _params: dict[str, object]
    ) -> uuid.UUID:
        """兼容旧游标查询，返回向量库中的最大分块主键。

        Args: statement, _params。
        """
        compiled_sql.append(str(statement))
        return max(existing)

    async def _fake_scalars(
        statement: TextClause, params: dict[str, object]
    ) -> _FakeScalarResult:
        """返回查询批次中实际存在于向量库的分块主键。

        Args: statement, params。
        """
        compiled = str(statement.compile(dialect=postgresql.dialect()))
        compiled_sql.append(compiled)
        wanted = cast("Sequence[uuid.UUID]", params["ids"])
        return _FakeScalarResult([cid for cid in wanted if cid in existing])

    fake_vector = MagicMock(spec=AsyncSession)
    fake_vector.scalar = AsyncMock(side_effect=_fake_scalar)
    fake_vector.scalars = AsyncMock(side_effect=_fake_scalars)

    async with sqlite_kb_db() as (_, maker), maker() as session:
        base, _source, doc, _seed_chunks = await seed_base_doc_chunks(
            session, SeedOptions(texts=())
        )
        session.add_all(
            [
                KnowledgeChunk(
                    id=early_id,
                    base_id=base.id,
                    document_id=doc.id,
                    ordinal=0,
                    text="早期缺失块",
                    locator_json={"page": 1},
                ),
                KnowledgeChunk(
                    id=late_id,
                    base_id=base.id,
                    document_id=doc.id,
                    ordinal=1,
                    text="晚期已写块",
                    locator_json={"page": 2},
                ),
            ]
        )
        job = ReembeddingJob(
            id=uuid7(),
            base_id=base.id,
            requested_by=uuid7(),
            request_key_hash="c" * 64,
            target_space_id="space-split",
            target_model=TARGET_MODEL,
            target_dimensions=1024,
            expected_revision=0,
            total_documents=1,
            total_chunks=2,
            status="running",
            traceparent=TRACEPARENT,
        )
        session.add(job)
        await session.flush()

        session.info[VECTOR_SESSION_KEY] = fake_vector
        assert await jobs.remaining(session, job, 0) == []
        missing = await jobs.remaining(session, job, 1)
        assert missing == [(early_id, "早期缺失块")]
        assert any("ANY" in sql for sql in compiled_sql)
        existing.add(early_id)
        assert await jobs.remaining(session, job, 10) == []
        assert (
            cast(
                "AsyncMilvusClient | None", session.info.get(MILVUS_CLIENT_KEY)
            )
            is None
        )
        assert (
            await session.scalar(
                select(KnowledgeChunk.id).where(KnowledgeChunk.id == early_id)
            )
            == early_id
        )

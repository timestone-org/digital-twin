"""验证知识库 Milvus 摄取发布、余弦检索、跨维度整库重嵌与级联清理端到端链路。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from unit.milvus_fakes import open_milvus_test_pair

from knowledge_server.apps.knowledge.crud import (
    ingest_vectors,
    knowledge_base,
    reembedding,
    source_records,
)
from knowledge_server.apps.knowledge.crud.milvus_schema import (
    kb_chunk_collection,
    kb_generation_collection,
    kb_ingest_collection,
)
from knowledge_server.apps.knowledge.crud.session_route import (
    MILVUS_CLIENT_KEY,
    purge_base_vectors,
    purge_document_vectors,
)
from knowledge_server.apps.knowledge.models import (
    KnowledgeBase,
    KnowledgeChunk,
    KnowledgeDocument,
    KnowledgeSource,
    ReembeddingJob,
)
from knowledge_server.apps.knowledge.services.indexing import (
    MilvusVectorIndex,
    VectorQuery,
)
from knowledge_server.orm import Base
from lib.db import AsyncMilvusClient, run_after_commit_hooks
from lib.utils.ids import uuid7

_E2E_TABLES = frozenset(  # 端到端测试关系表清单
    {
        "kb_bases",
        "kb_sources",
        "kb_documents",
        "kb_chunks",
        "kb_source_records",
        "kb_reembeddings",
        "kb_reembedding_audits",
    }
)


@asynccontextmanager
async def _relational_store() -> (
    AsyncGenerator[tuple[AsyncEngine, async_sessionmaker[AsyncSession]]]
):
    """创建隔离的内存关系库引擎与会话工厂。"""
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    tables = [
        table
        for table in Base.metadata.sorted_tables
        if table.name in _E2E_TABLES
    ]
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: Base.metadata.create_all(
                bind=sync_conn.execution_options(
                    schema_translate_map={"knowledge": None}
                ),
                tables=tables,
            )
        )
    maker = async_sessionmaker(
        engine.execution_options(schema_translate_map={"knowledge": None}),
        expire_on_commit=False,
    )
    try:
        yield engine, maker
    finally:
        await engine.dispose()


@asynccontextmanager
async def _tx(
    maker: async_sessionmaker[AsyncSession], client: AsyncMilvusClient
) -> AsyncGenerator[AsyncSession]:
    """打开绑定 Milvus 客户端并在提交后触发清理钩子的关系事务。

    Args: maker, client。
    """
    async with maker() as session:
        session.info[MILVUS_CLIENT_KEY] = client
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
        else:
            await session.commit()
            await run_after_commit_hooks(session)


async def test_knowledge_milvus_full_lifecycle_e2e() -> None:
    """验证摄取暂存、发布检索、屏蔽历史修订、跨维度重嵌切代与级联清理全流程。"""
    index = MilvusVectorIndex()
    async with (
        open_milvus_test_pair(db_prefix="dt_kb_e2e") as (
            client,
            fresh_reader,
            _is_live,
        ),
        _relational_store() as (_, maker),
    ):
        async with _tx(maker, client) as session:
            base = KnowledgeBase(
                id=uuid7(),
                name="暖通运行规程库",
                owner_id="ops-admin",
                embedding_space_id="space-16",
                embedding_model="embed-16",
                dimensions=16,
            )
            source = KnowledgeSource(
                id=uuid7(),
                base_id=base.id,
                kind="upload",
                name="规程上传",
                config_json={},
            )
            doc_current = KnowledgeDocument(
                id=uuid7(),
                base_id=base.id,
                source_id=source.id,
                external_ref="doc-cur",
                title="冷机启停规范",
                content_hash=uuid.uuid4().hex * 2,
                status="ready",
                chunk_count=2,
                source_revision_state="current",
            )
            doc_hist = KnowledgeDocument(
                id=uuid7(),
                base_id=base.id,
                source_id=source.id,
                external_ref="doc-hist",
                title="旧版冷机规范",
                content_hash=uuid.uuid4().hex * 2,
                status="ready",
                chunk_count=1,
                source_revision_state="historical",
            )
            session.add_all([base, source, doc_current, doc_hist])
            cur_chunks = [
                KnowledgeChunk(
                    id=uuid7(),
                    base_id=base.id,
                    document_id=doc_current.id,
                    ordinal=0,
                    text="冷水机组开机前先启冷却泵",
                    locator_json={"page": 1},
                ),
                KnowledgeChunk(
                    id=uuid7(),
                    base_id=base.id,
                    document_id=doc_current.id,
                    ordinal=1,
                    text="供回水温差稳定后加载压缩机",
                    locator_json={"page": 2},
                ),
            ]
            hist_chunk = KnowledgeChunk(
                id=uuid7(),
                base_id=base.id,
                document_id=doc_hist.id,
                ordinal=0,
                text="历史修订条款不应召回",
                locator_json={"page": 1},
            )
            session.add_all([*cur_chunks, hist_chunk])
            await session.flush()

            attempt_cur = uuid7()
            await ingest_vectors.stage(
                session,
                doc_current.id,
                attempt_cur,
                0,
                [[1.0] + [0.0] * 15, [0.0, 1.0] + [0.0] * 14],
            )
            written = await ingest_vectors.write_staged_vectors(
                session,
                base.id,
                doc_current.id,
                attempt_cur,
                ingest_vectors.VectorTarget(None, "space:space-16", 16),
            )
            assert written == 2
            await ingest_vectors.discard(
                session, doc_current.id, attempt_cur, 16
            )

            attempt_hist = uuid7()
            await ingest_vectors.stage(
                session,
                doc_hist.id,
                attempt_hist,
                0,
                [[1.0] + [0.0] * 15],
            )
            assert (
                await ingest_vectors.write_staged_vectors(
                    session,
                    base.id,
                    doc_hist.id,
                    attempt_hist,
                    ingest_vectors.VectorTarget(None, "space:space-16", 16),
                )
                == 1
            )
            await ingest_vectors.discard(session, doc_hist.id, attempt_hist, 16)

            assert (
                await source_records.has_current_vectors(session, doc_current)
                is True
            )
            assert await knowledge_base.unverified_vectors(
                session, [base.id]
            ) == {base.id}
            hits = await index.search(
                session,
                VectorQuery(
                    base_id=base.id,
                    vector=[1.0] + [0.0] * 15,
                    limit=5,
                    model_tag="space:space-16",
                ),
            )
            assert [hit.chunk_id for hit in hits] == [cur_chunks[0].id]
            session.info[MILVUS_CLIENT_KEY] = fresh_reader
            fresh_chunk_hits = await index.search(
                session,
                VectorQuery(
                    base_id=base.id,
                    vector=[1.0] + [0.0] * 15,
                    limit=5,
                    model_tag="space:space-16",
                ),
            )
            assert [hit.chunk_id for hit in fresh_chunk_hits] == [
                cur_chunks[0].id
            ]
            session.info[MILVUS_CLIENT_KEY] = client

            job = ReembeddingJob(
                id=uuid7(),
                base_id=base.id,
                requested_by=uuid7(),
                request_key_hash="e" * 64,
                target_space_id="space-32",
                target_model="embed-32",
                target_dimensions=32,
                expected_revision=0,
                total_documents=1,
                total_chunks=2,
                status="running",
                traceparent="00-" + "a" * 32 + "-" + "b" * 16 + "-01",
            )
            session.add(job)
            await session.flush()

            pending = await reembedding.remaining(session, job, 10)
            assert [cid for cid, _ in pending] == sorted(
                [cur_chunks[0].id, cur_chunks[1].id]
            )
            vectors_32 = [
                (
                    cid,
                    (
                        [0.0, 1.0] + [0.0] * 30
                        if cid == cur_chunks[1].id
                        else [1.0] + [0.0] * 31
                    ),
                )
                for cid, _ in pending
            ]
            await reembedding.put_vectors(session, job.id, vectors_32)
            assert await reembedding.remaining(session, job, 10) == []
            assert await reembedding.count_vectors(session, job.id, 32) == 2

            base.active_embedding_generation_id = job.id
            base.embedding_space_id = "space-32"
            base.embedding_model = "embed-32"
            base.dimensions = 32
            job.status = "succeeded"
            await session.flush()

            gen_hits = await index.search(
                session,
                VectorQuery(
                    base_id=base.id,
                    vector=[0.0, 1.0] + [0.0] * 30,
                    limit=5,
                    model_tag="space:space-32",
                    generation_id=job.id,
                ),
            )
            assert [hit.chunk_id for hit in gen_hits] == [cur_chunks[1].id]
            session.info[MILVUS_CLIENT_KEY] = fresh_reader
            fresh_gen_hits = await index.search(
                session,
                VectorQuery(
                    base_id=base.id,
                    vector=[0.0, 1.0] + [0.0] * 30,
                    limit=5,
                    model_tag="space:space-32",
                    generation_id=job.id,
                ),
            )
            assert [hit.chunk_id for hit in fresh_gen_hits] == [
                cur_chunks[1].id
            ]
            session.info[MILVUS_CLIENT_KEY] = client
            assert (
                await source_records.has_current_vectors(session, doc_current)
                is True
            )

            base_id = base.id
            doc_cur_id = doc_current.id
            doc_hist_id = doc_hist.id
            cur_chunk_ids = [chunk.id for chunk in cur_chunks]
            job_id = job.id

        async with _tx(maker, client) as session:
            await purge_document_vectors(session, [doc_cur_id], cur_chunk_ids)
            await session.execute(
                delete(KnowledgeDocument).where(
                    KnowledgeDocument.id == doc_cur_id
                )
            )
        assert (
            await client.count(
                kb_generation_collection(32), consistency_level="Strong"
            )
            == 0
        )

        async with _tx(maker, client) as session:
            await purge_base_vectors(
                session,
                base_id,
                document_ids=[doc_hist_id],
                generation_ids=[job_id],
            )
        assert (
            await client.count(
                kb_chunk_collection(16), consistency_level="Strong"
            )
            == 0
        )
        assert (
            await client.count(
                kb_ingest_collection(16), consistency_level="Strong"
            )
            == 0
        )

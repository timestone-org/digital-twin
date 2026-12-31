"""验证知识库 Milvus 集合规格、索引检索、摄取暂存与整库重嵌核心契约。"""

from __future__ import annotations

import ast
import importlib.util
import uuid
from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from unit.milvus_fakes import InMemoryMilvusTransport

from knowledge_server import milvus_schema as leaf_milvus_schema
from knowledge_server.apps.knowledge.crud import (
    ingest_vectors,
    knowledge_base,
    reembedding,
    source_records,
)
from knowledge_server.apps.knowledge.crud import (
    milvus_schema as crud_milvus_schema,
)
from knowledge_server.apps.knowledge.crud.milvus_schema import (
    KB_CHUNK_PREFIX,
    KB_GENERATION_PREFIX,
    discover_kb_collections,
    kb_chunk_collection,
    kb_chunk_collection_spec,
    kb_generation_collection,
    kb_generation_collection_spec,
    kb_ingest_collection,
    kb_ingest_collection_spec,
)
from knowledge_server.apps.knowledge.crud.session_route import (
    MILVUS_CLIENT_KEY,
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
    VectorDimensionMismatch,
    VectorQuery,
)
from knowledge_server.orm import Base
from knowledge_server.runtime_params_store import supports_width
from lib.db import (
    MILVUS_CAPABILITIES,
    AsyncMilvusClient,
    MilvusCollectionSpec,
    datetime_to_us,
    run_after_commit_hooks,
)
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow


async def seed_milvus_chunk_vectors(
    client: AsyncMilvusClient,
    *,
    base_id: uuid.UUID,
    model: str,
    dimensions: int,
    rows: tuple[tuple[uuid.UUID, list[float]], ...],
) -> None:
    """向测试用 Milvus 分块集合批量写入预置向量。

    Args: client, base_id, model, dimensions, rows。
    """
    if not rows:
        return
    spec = kb_chunk_collection_spec(dimensions)
    await client.ensure_collection(spec)
    now_us = datetime_to_us(utcnow())
    base_text = str(base_id)
    await client.upsert(
        spec.name,
        [
            {
                "chunk_id": str(chunk_id),
                "base_id": base_text,
                "embedding_model": model,
                "updated_at_us": now_us,
                "embedding": [float(component) for component in vector],
            }
            for chunk_id, vector in rows
        ],
    )


_SQLITE_TABLES = frozenset(  # 单元测试内存库建表范围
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


@dataclass(frozen=True)
class SeedOptions:
    """封装测试知识库文档与分块写入参数。"""

    base_name: str = "演示库"
    doc_title: str = "文档一"
    revision_state: str | None = "current"
    texts: tuple[str, ...] = ("甲段正文", "乙段正文")
    status: str = "ready"
    base: KnowledgeBase | None = None
    source: KnowledgeSource | None = None


@asynccontextmanager
async def sqlite_kb_db() -> (
    AsyncGenerator[tuple[AsyncEngine, async_sessionmaker[AsyncSession]]]
):
    """创建仅含知识库核心表的内存 SQLite 异步引擎与会话工厂。"""
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    tables = [
        table
        for table in Base.metadata.sorted_tables
        if table.name in _SQLITE_TABLES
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
async def milvus_session(
    maker: async_sessionmaker[AsyncSession],
    client: AsyncMilvusClient,
) -> AsyncGenerator[AsyncSession]:
    """提供绑定 Milvus 客户端并在提交后执行回调的会话上下文。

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


def new_milvus_client() -> tuple[AsyncMilvusClient, InMemoryMilvusTransport]:
    """创建绑定内存 REST 传输层的异步 Milvus 客户端。"""
    transport = InMemoryMilvusTransport(
        initial_databases=("default", "digitaltwin")
    )
    client = AsyncMilvusClient(
        dsn="milvus+http://127.0.0.1:19530/digitaltwin",
        transport=transport,
    )
    return client, transport


async def seed_base_doc_chunks(
    session: AsyncSession, options: SeedOptions | None = None
) -> tuple[
    KnowledgeBase, KnowledgeSource, KnowledgeDocument, list[KnowledgeChunk]
]:
    """在关系库写入知识库、来源、文档及分块测试数据。Args: session, options。"""
    given = options or SeedOptions()
    target_base = given.base or KnowledgeBase(
        id=uuid7(),
        name=given.base_name,
        owner_id="owner-1",
        embedding_space_id="space-a",
        embedding_model="embed-v1",
        dimensions=4,
    )
    if given.base is None:
        session.add(target_base)
    target_source = given.source or KnowledgeSource(
        id=uuid7(),
        base_id=target_base.id,
        kind="upload",
        name="上传来源",
        config_json={},
    )
    if given.source is None:
        session.add(target_source)
    doc = KnowledgeDocument(
        id=uuid7(),
        base_id=target_base.id,
        source_id=target_source.id,
        external_ref=f"ref-{uuid.uuid4().hex[:8]}",
        title=given.doc_title,
        content_hash=uuid.uuid4().hex * 2,
        status=given.status,
        chunk_count=len(given.texts),
        source_revision_state=given.revision_state,
    )
    session.add(doc)
    chunks = [
        KnowledgeChunk(
            id=uuid7(),
            base_id=target_base.id,
            document_id=doc.id,
            ordinal=ordinal,
            text=body,
            locator_json={"page": ordinal + 1},
        )
        for ordinal, body in enumerate(given.texts)
    ]
    session.add_all(chunks)
    await session.flush()
    return target_base, target_source, doc, chunks


def _load_bootstrap_specs() -> dict[str, Callable[[int], MilvusCollectionSpec]]:
    """动态加载部署自举模块中的三类知识库 Milvus 规格构造器。"""
    bootstrap_path = (
        Path(__file__).resolve().parents[5] / "deploy" / "tier_bootstrap.py"
    )
    spec = importlib.util.spec_from_file_location(
        "tier_bootstrap_contract", bootstrap_path
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    namespace = vars(module)
    return {
        "chunk": cast(
            "Callable[[int], MilvusCollectionSpec]",
            namespace["_milvus_kb_chunk_spec"],
        ),
        "generation": cast(
            "Callable[[int], MilvusCollectionSpec]",
            namespace["_milvus_kb_generation_spec"],
        ),
        "ingest": cast(
            "Callable[[int], MilvusCollectionSpec]",
            namespace["_milvus_kb_ingest_spec"],
        ),
    }


def test_kb_collection_specs_align_verbatim_with_tier_bootstrap() -> None:
    """验证知识库三类 Milvus 集合规格与部署自举模块逐字段完全一致。"""
    bootstrap_specs = _load_bootstrap_specs()
    for dim in (4, 1024, 2048):
        assert kb_chunk_collection_spec(dim) == bootstrap_specs["chunk"](dim)
        assert kb_generation_collection_spec(dim) == bootstrap_specs[
            "generation"
        ](dim)
        assert kb_ingest_collection_spec(dim) == bootstrap_specs["ingest"](dim)
    assert kb_chunk_collection(384) == "dt_kb_chunk_embeddings_384"
    assert kb_generation_collection(384) == "dt_kb_generation_embeddings_384"
    assert kb_ingest_collection(384) == "dt_kb_ingest_vectors_384"
    for invalid in (0, -8, MILVUS_CAPABILITIES.max_dimensions + 1, True):
        with pytest.raises(ValueError, match="维度"):
            kb_chunk_collection(invalid)


def test_knowledge_milvus_schema_leaf_reexports_and_imports() -> None:
    """验证知识库 Milvus 规格叶子模块仅依赖 lib.db 且 CRUD 薄层重导出一致。"""
    expected_exports = (
        "KB_CHUNK_PREFIX",
        "KB_GENERATION_PREFIX",
        "KB_INGEST_PREFIX",
        "discover_kb_collections",
        "kb_chunk_collection",
        "kb_chunk_collection_spec",
        "kb_generation_collection",
        "kb_generation_collection_spec",
        "kb_ingest_collection",
        "kb_ingest_collection_spec",
        "parse_kb_collection_dim",
        "validate_kb_dimensions",
    )
    assert tuple(crud_milvus_schema.__all__) == expected_exports
    assert tuple(leaf_milvus_schema.__all__) == expected_exports
    for name in expected_exports:
        crud_symbol: object = getattr(crud_milvus_schema, name)
        leaf_symbol: object = getattr(leaf_milvus_schema, name)
        assert crud_symbol is leaf_symbol
        assert crud_symbol == leaf_symbol

    assert leaf_milvus_schema.__file__ is not None
    leaf_path = Path(leaf_milvus_schema.__file__)
    tree = ast.parse(leaf_path.read_text(encoding="utf-8"))
    imported_modules: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported_modules.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            prefix = "." * node.level
            imported_modules.add(f"{prefix}{node.module or ''}")
    assert imported_modules == {"__future__", "lib.db"}


async def test_discover_kb_collections_filters_prefix_and_valid_dims() -> None:
    """验证集合发现仅保留前缀匹配且后缀为合法正整数维度的集合名。"""
    client, _ = new_milvus_client()
    await client.ensure_collection(kb_chunk_collection_spec(8))
    await client.ensure_collection(kb_chunk_collection_spec(16))
    await client.ensure_collection(kb_generation_collection_spec(8))
    for bad_name in (
        "dt_kb_chunk_embeddings_bad",
        "dt_kb_chunk_embeddings_08",
        f"{KB_CHUNK_PREFIX}{MILVUS_CAPABILITIES.max_dimensions + 1}",
    ):
        await client.ensure_collection(
            MilvusCollectionSpec(
                name=bad_name,
                fields=kb_chunk_collection_spec(8).fields,
                indexes=kb_chunk_collection_spec(8).indexes,
            )
        )
    discovered = await discover_kb_collections(client, KB_CHUNK_PREFIX)
    assert discovered == [
        "dt_kb_chunk_embeddings_16",
        "dt_kb_chunk_embeddings_8",
    ]
    assert await discover_kb_collections(client, KB_GENERATION_PREFIX) == [
        "dt_kb_generation_embeddings_8"
    ]
    await client.dispose()


async def test_milvus_vector_index_upsert_search_overfetch_and_guards() -> None:
    """验证 MilvusVectorIndex 写入、二趟过采样过滤、代次检索与维度护栏。"""
    client, transport = new_milvus_client()
    index = MilvusVectorIndex()
    async with sqlite_kb_db() as (_, maker):
        async with milvus_session(maker, client) as session:
            base, source, _current_doc, current_chunks = (
                await seed_base_doc_chunks(
                    session,
                    SeedOptions(
                        doc_title="现行文档",
                        revision_state="current",
                        texts=("目标正文", "次选正文"),
                    ),
                )
            )
            _, _, _hist_doc, hist_chunks = await seed_base_doc_chunks(
                session,
                SeedOptions(
                    doc_title="历史文档",
                    revision_state="historical",
                    texts=tuple(f"历史块-{idx_item}" for idx_item in range(42)),
                    base=base,
                    source=source,
                ),
            )
            rows_payload = [
                (chunk.id, [1.0, 0.0, 0.0, 0.0]) for chunk in hist_chunks
            ] + [
                (current_chunks[0].id, [0.8, 0.6, 0.0, 0.0]),
                (current_chunks[1].id, [0.5, 0.86, 0.0, 0.0]),
            ]
            await seed_milvus_chunk_vectors(
                client,
                base_id=base.id,
                model="space:s1",
                dimensions=4,
                rows=tuple(rows_payload),
            )
            hits = await index.search(
                session,
                VectorQuery(
                    base_id=base.id,
                    vector=[1.0, 0.0, 0.0, 0.0],
                    limit=2,
                    model_tag="space:s1",
                ),
            )
            assert [hit.chunk_id for hit in hits] == [
                current_chunks[0].id,
                current_chunks[1].id,
            ]
            search_reqs = [
                item
                for item in transport.requests
                if item.endpoint == "/v2/vectordb/entities/search"
            ]
            assert len(search_reqs) == 2
            first_params = cast(
                "dict[str, object]", search_reqs[0].payload["searchParams"]
            )
            second_params = cast(
                "dict[str, object]", search_reqs[1].payload["searchParams"]
            )
            assert first_params["metricType"] == "COSINE"
            assert cast("dict[str, int]", first_params["params"])["ef"] == 256
            assert second_params["metricType"] == "COSINE"
            assert cast("dict[str, int]", second_params["params"])["ef"] >= 256

            generation_id = uuid7()
            await reembedding.put_vectors(
                session,
                generation_id,
                [(current_chunks[1].id, [0.0, 1.0, 0.0, 0.0])],
            )
            gen_hits = await index.search(
                session,
                VectorQuery(
                    base_id=base.id,
                    vector=[0.0, 1.0, 0.0, 0.0],
                    limit=2,
                    model_tag="ignored",
                    generation_id=generation_id,
                ),
            )
            assert [hit.chunk_id for hit in gen_hits] == [current_chunks[1].id]

            fresh_reader = AsyncMilvusClient(
                dsn="milvus+http://127.0.0.1:19530/digitaltwin",
                transport=transport,
            )
            try:
                before_describe = sum(
                    1
                    for item in transport.requests
                    if item.endpoint == "/v2/vectordb/collections/describe"
                )
                async with milvus_session(maker, fresh_reader) as read_session:
                    fresh_chunk_hits = await index.search(
                        read_session,
                        VectorQuery(
                            base_id=base.id,
                            vector=[1.0, 0.0, 0.0, 0.0],
                            limit=2,
                            model_tag="space:s1",
                        ),
                    )
                    fresh_gen_hits = await index.search(
                        read_session,
                        VectorQuery(
                            base_id=base.id,
                            vector=[0.0, 1.0, 0.0, 0.0],
                            limit=2,
                            model_tag="ignored",
                            generation_id=generation_id,
                        ),
                    )
                after_describe = sum(
                    1
                    for item in transport.requests
                    if item.endpoint == "/v2/vectordb/collections/describe"
                )
                assert after_describe >= before_describe + 2
                assert [hit.chunk_id for hit in fresh_chunk_hits] == [
                    current_chunks[0].id,
                    current_chunks[1].id,
                ]
                assert [hit.chunk_id for hit in fresh_gen_hits] == [
                    current_chunks[1].id
                ]
            finally:
                await fresh_reader.dispose()
            assert (
                await index.search(
                    session,
                    VectorQuery(
                        base_id=base.id,
                        vector=[1.0] * 12,
                        limit=2,
                        model_tag="space:s1",
                    ),
                )
                == []
            )
            assert (
                await index.search(
                    session,
                    VectorQuery(
                        base_id=base.id,
                        vector=[1.0, 0.0, 0.0, 0.0],
                        limit=0,
                        model_tag="space:s1",
                    ),
                )
                == []
            )
            with pytest.raises(VectorDimensionMismatch):
                await index.search(
                    session,
                    VectorQuery(
                        base_id=base.id,
                        vector=[],
                        limit=2,
                        model_tag="space:s1",
                    ),
                )
        async with maker() as unbound_session:
            with pytest.raises(RuntimeError, match="Milvus"):
                await index.search(
                    unbound_session,
                    VectorQuery(
                        base_id=uuid7(),
                        vector=[1.0, 0.0, 0.0, 0.0],
                        limit=1,
                        model_tag="space:s1",
                    ),
                )
    await client.dispose()


async def test_ingest_stage_publish_discard_and_vector_probes() -> None:
    """验证暂存写入、活动发布、清理、遗留检测与当前向量核验语义。"""
    client, _ = new_milvus_client()
    async with (
        sqlite_kb_db() as (_, maker),
        milvus_session(maker, client) as session,
    ):
        base, source, doc, chunks = await seed_base_doc_chunks(
            session, SeedOptions(texts=("首块", "次块"))
        )
        attempt = uuid7()
        assert (
            await ingest_vectors.write_staged_vectors(
                session,
                base.id,
                doc.id,
                attempt,
                ingest_vectors.VectorTarget(None, "space:space-a", 4),
            )
            == 0
        )
        assert not await ingest_vectors.has_legacy_vectors(session, base.id)
        assert not await source_records.has_current_vectors(session, doc)

        await ingest_vectors.stage(session, doc.id, attempt, 0, [])
        await ingest_vectors.stage(
            session,
            doc.id,
            attempt,
            0,
            [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0]],
        )
        written = await ingest_vectors.write_staged_vectors(
            session,
            base.id,
            doc.id,
            attempt,
            ingest_vectors.VectorTarget(None, "space:space-a", 4),
        )
        assert written == 2
        await ingest_vectors.discard(session, doc.id, attempt, 4)
        assert (
            await client.count(
                kb_ingest_collection(4), consistency_level="Strong"
            )
            == 0
        )
        assert await ingest_vectors.has_legacy_vectors(session, base.id)
        assert await knowledge_base.unverified_vectors(session, [base.id]) == {
            base.id
        }
        assert await source_records.has_current_vectors(session, doc)

        gen_id = uuid7()
        attempt_gen = uuid7()
        await ingest_vectors.stage(
            session,
            doc.id,
            attempt_gen,
            0,
            [[0.5, 0.5, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]],
        )
        gen_written = await ingest_vectors.write_staged_vectors(
            session,
            base.id,
            doc.id,
            attempt_gen,
            ingest_vectors.VectorTarget(gen_id, "space:space-b", 4),
        )
        assert gen_written == 2
        base.active_embedding_generation_id = gen_id
        base.dimensions = None
        await session.flush()
        assert await source_records.has_current_vectors(session, doc)
        assert await reembedding.count_vectors(session, gen_id, 0) == len(
            chunks
        )
        await ingest_vectors.discard(session, doc.id, attempt_gen, 8)
        assert source.id is not None
    await client.dispose()


async def test_reembedding_remaining_count_and_sweep_semantics() -> None:
    """验证整库重嵌键集扫描、代次计数与过期暂存/非活动代次清理语义。"""
    client, _ = new_milvus_client()
    async with (
        sqlite_kb_db() as (_, maker),
        milvus_session(maker, client) as session,
    ):
        base, source, doc, _chunks = await seed_base_doc_chunks(
            session, SeedOptions(texts=("块一", "块二", "块三"))
        )
        await seed_base_doc_chunks(
            session,
            SeedOptions(
                doc_title="历史修订",
                revision_state="historical",
                texts=("历史块",),
                base=base,
                source=source,
            ),
        )
        active_job = ReembeddingJob(
            id=uuid7(),
            base_id=base.id,
            requested_by=uuid7(),
            request_key_hash="a" * 64,
            target_space_id="space-new",
            target_model="embed-v2",
            target_dimensions=8,
            expected_revision=0,
            total_documents=1,
            total_chunks=3,
            status="running",
            traceparent="00-" + "1" * 32 + "-" + "2" * 16 + "-01",
        )
        base2, _src2, _doc2, chunks2 = await seed_base_doc_chunks(
            session,
            SeedOptions(
                base_name="旧重嵌库", doc_title="旧文档", texts=("旧块",)
            ),
        )
        stale_job = ReembeddingJob(
            id=uuid7(),
            base_id=base2.id,
            requested_by=uuid7(),
            request_key_hash="b" * 64,
            target_space_id="space-old",
            target_model="embed-v0",
            target_dimensions=8,
            expected_revision=0,
            total_documents=1,
            total_chunks=1,
            status="failed",
            traceparent="00-" + "3" * 32 + "-" + "4" * 16 + "-01",
        )
        session.add_all([active_job, stale_job])
        await session.flush()

        assert await reembedding.index_dimensions(session, 384) == 384
        assert await reembedding.index_dimensions(session, 0) is None
        assert (
            await reembedding.index_dimensions(
                session, MILVUS_CAPABILITIES.max_dimensions + 1
            )
            is None
        )
        assert await supports_width(session, 1536) is True
        assert await supports_width(session, 0) is False
        assert await reembedding.remaining(session, active_job, 0) == []

        first_batch = await reembedding.remaining(session, active_job, 2)
        assert len(first_batch) == 2
        await reembedding.put_vectors(
            session,
            active_job.id,
            [(cid, [0.25] * 8) for cid, _ in first_batch],
        )
        assert await reembedding.count_vectors(session, active_job.id, 8) == 2
        second_batch = await reembedding.remaining(session, active_job, 5)
        assert len(second_batch) == 1
        await reembedding.put_vectors(
            session,
            active_job.id,
            [(cid, [0.5] * 8) for cid, _ in second_batch],
        )
        assert await reembedding.remaining(session, active_job, 5) == []
        assert await reembedding.count_vectors(session, active_job.id, 8) == 3

        await reembedding.put_vectors(
            session, stale_job.id, [(chunks2[0].id, [0.1] * 8)]
        )
        old_us = datetime_to_us(utcnow() - timedelta(hours=2))
        fresh_us = datetime_to_us(utcnow())
        await client.ensure_collection(kb_ingest_collection_spec(8))
        _, _, running_doc, _ = await seed_base_doc_chunks(
            session,
            SeedOptions(
                doc_title="解析中",
                status="embedding",
                texts=("在途块",),
                base=base,
                source=source,
            ),
        )
        deleted_doc_id = uuid7()
        await client.upsert(
            kb_ingest_collection(8),
            [
                {
                    "entry_id": f"{doc.id}:att1:0",
                    "document_id": str(doc.id),
                    "attempt": "att1",
                    "ordinal": 0,
                    "created_at_us": old_us,
                    "embedding": [0.1] * 8,
                },
                {
                    "entry_id": f"{deleted_doc_id}:att2:0",
                    "document_id": str(deleted_doc_id),
                    "attempt": "att2",
                    "ordinal": 0,
                    "created_at_us": old_us,
                    "embedding": [0.2] * 8,
                },
                {
                    "entry_id": f"{running_doc.id}:att3:0",
                    "document_id": str(running_doc.id),
                    "attempt": "att3",
                    "ordinal": 0,
                    "created_at_us": old_us,
                    "embedding": [0.3] * 8,
                },
                {
                    "entry_id": f"{doc.id}:att4:0",
                    "document_id": str(doc.id),
                    "attempt": "att4",
                    "ordinal": 0,
                    "created_at_us": fresh_us,
                    "embedding": [0.4] * 8,
                },
            ],
        )
        assert await reembedding.sweep(session, 0) == 0
        removed = await reembedding.sweep(session, 10)
        assert removed == 3
        assert await reembedding.count_vectors(session, stale_job.id, 8) == 0
        assert await reembedding.count_vectors(session, active_job.id, 8) == 3
        assert (
            await client.count(
                kb_ingest_collection(8), consistency_level="Strong"
            )
            == 2
        )
    await client.dispose()

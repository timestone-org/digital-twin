"""验证知识库 Milvus 提交后级联清理、错误传播、结构探测与容器应用装配契约。"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import replace
from typing import cast

import pytest
from pydantic import SecretStr
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from unit.milvus_fakes import json_response
from unit.test_milvus_knowledge import (
    SeedOptions,
    milvus_session,
    new_milvus_client,
    seed_base_doc_chunks,
    sqlite_kb_db,
)

from knowledge_server import container as container_module
from knowledge_server.app import api_surface
from knowledge_server.apps.knowledge.crud import ingest_vectors, reembedding
from knowledge_server.apps.knowledge.crud.milvus_maintenance import (
    count_ignoring_missing,
    delete_ignoring_missing,
    get_ignoring_missing,
    query_ignoring_missing,
)
from knowledge_server.apps.knowledge.crud.milvus_schema import (
    kb_chunk_collection,
    kb_chunk_collection_spec,
    kb_generation_collection,
    kb_ingest_collection,
)
from knowledge_server.apps.knowledge.crud.session_route import (
    is_milvus_vector,
    is_split_vector,
    milvus_client_of,
    paired_session_factory,
    purge_base_vectors,
    purge_chunk_vectors,
    purge_document_vectors,
)
from knowledge_server.apps.knowledge.models import KnowledgeDocument
from knowledge_server.apps.knowledge.services.assembly import index_pair
from knowledge_server.apps.knowledge.services.capability import (
    ModelLanes,
    capability_of,
)
from knowledge_server.apps.knowledge.services.indexing import (
    MILVUS,
    PGVECTOR,
    MilvusVectorIndex,
    PgVectorIndex,
    VectorQuery,
    VectorRows,
    build_indexes,
)
from knowledge_server.container import build_container
from knowledge_server.deps import get_sync_sessions
from knowledge_server.schema import SchemaFacts, read_milvus_schema_facts
from knowledge_server.settings import Settings
from knowledge_server.worker import (
    WorkerRuntime,
    build_runtime,
    run_until_stopped,
)
from lib.db import (
    MILVUS_CAPABILITIES,
    AsyncMilvusClient,
    Database,
    MilvusConsistencyLevel,
    MilvusError,
    PoolProfile,
)
from lib.utils.ids import uuid7


def _milvus_settings(base_settings: Settings) -> Settings:
    """基于默认测试配置构造启用独立 Milvus 向量库的配置。

    Args: base_settings。
    """
    return base_settings.model_copy(
        update={
            "vector_engine": "milvus",
            "vector_host": "127.0.0.1",
            "vector_port": 19530,
            "vector_user": "root",
            "vector_password": SecretStr("secret-token"),
            "vector_db": "digitaltwin",
            "embedding_dimensions": 1024,
        }
    )


async def _abort_with_scheduled_purges(
    maker: async_sessionmaker[AsyncSession],
    client: AsyncMilvusClient,
    doc_id: uuid.UUID,
    chunk_ids: list[uuid.UUID],
) -> None:
    """在关系事务中登记清理钩子后主动抛错触发回滚。

    Args: maker, client, doc_id, chunk_ids。
    """
    async with milvus_session(maker, client) as session:
        await purge_chunk_vectors(session, [chunk_ids[0]])
        await purge_document_vectors(session, [doc_id], [chunk_ids[1]])
        raise RuntimeError("abort-tx")


async def test_after_commit_purge_respects_rollback_and_commit() -> None:
    """验证事务回滚不误删 Milvus 向量，仅在关系事务提交后级联清理。"""
    client, _ = new_milvus_client()
    async with sqlite_kb_db() as (_, maker):
        async with milvus_session(maker, client) as session:
            base, source, doc1, chunks1 = await seed_base_doc_chunks(
                session, SeedOptions(doc_title="文档甲", texts=("甲一", "甲二"))
            )
            _, _, doc2, chunks2 = await seed_base_doc_chunks(
                session,
                SeedOptions(
                    doc_title="文档乙",
                    texts=("乙一",),
                    base=base,
                    source=source,
                ),
            )
            gen_id = uuid7()
            index = MilvusVectorIndex()
            await index.upsert(
                session,
                VectorRows(
                    base_id=base.id,
                    model="space:s1",
                    dimensions=4,
                    rows=(
                        (chunks1[0].id, [1.0, 0.0, 0.0, 0.0]),
                        (chunks1[1].id, [0.0, 1.0, 0.0, 0.0]),
                        (chunks2[0].id, [0.0, 0.0, 1.0, 0.0]),
                    ),
                ),
            )
            await reembedding.put_vectors(
                session,
                gen_id,
                [
                    (chunks1[0].id, [1.0, 0.0, 0.0, 0.0]),
                    (chunks2[0].id, [0.0, 0.0, 1.0, 0.0]),
                ],
            )
            await ingest_vectors.stage(
                session, doc1.id, uuid7(), 0, [[1.0, 0.0, 0.0, 0.0]]
            )
            await ingest_vectors.stage(
                session, doc2.id, uuid7(), 0, [[0.0, 0.0, 1.0, 0.0]]
            )

        with pytest.raises(RuntimeError, match="abort-tx"):
            await _abort_with_scheduled_purges(
                maker, client, doc1.id, [chunks1[0].id, chunks1[1].id]
            )
        assert (
            await client.count(
                kb_chunk_collection(4), consistency_level="Strong"
            )
            == 3
        )
        assert (
            await client.count(
                kb_ingest_collection(4), consistency_level="Strong"
            )
            == 2
        )

        async with milvus_session(maker, client) as session:
            await purge_document_vectors(
                session, [doc1.id], [chunks1[0].id, chunks1[1].id]
            )
            await session.execute(
                delete(KnowledgeDocument).where(KnowledgeDocument.id == doc1.id)
            )
        assert (
            await client.count(
                kb_chunk_collection(4), consistency_level="Strong"
            )
            == 1
        )
        assert (
            await client.count(
                kb_generation_collection(4), consistency_level="Strong"
            )
            == 1
        )
        assert (
            await client.count(
                kb_ingest_collection(4), consistency_level="Strong"
            )
            == 1
        )

        async with milvus_session(maker, client) as session:
            await purge_base_vectors(
                session,
                base.id,
                document_ids=[doc2.id],
                generation_ids=[gen_id],
            )
        assert (
            await client.count(
                kb_chunk_collection(4), consistency_level="Strong"
            )
            == 0
        )
        assert (
            await client.count(
                kb_generation_collection(4), consistency_level="Strong"
            )
            == 0
        )
        assert (
            await client.count(
                kb_ingest_collection(4), consistency_level="Strong"
            )
            == 0
        )
    await client.dispose()


async def test_milvus_helpers_propagate_non_missing_errors() -> None:
    """验证除集合缺失外的 Milvus 异常均向上传播而非静默吞并。"""
    client, transport = new_milvus_client()
    assert await count_ignoring_missing(client, kb_chunk_collection(4)) == 0
    assert await query_ignoring_missing(client, kb_chunk_collection(4)) == []
    await delete_ignoring_missing(client, kb_chunk_collection(4), ids=["a"])
    rows, has_col = await get_ignoring_missing(
        client, kb_chunk_collection(4), ["a"]
    )
    assert rows == []
    assert has_col is False

    outage = json_response(code=500, message="backend failed", status_code=503)
    for endpoint, coro in (
        (
            "/v2/vectordb/entities/get",
            get_ignoring_missing(client, kb_chunk_collection(4), ["a"]),
        ),
        (
            "/v2/vectordb/entities/query",
            count_ignoring_missing(client, kb_chunk_collection(4)),
        ),
        (
            "/v2/vectordb/entities/query",
            query_ignoring_missing(client, kb_chunk_collection(4)),
        ),
        (
            "/v2/vectordb/entities/delete",
            delete_ignoring_missing(
                client, kb_chunk_collection(4), filter_expr='chunk_id == "a"'
            ),
        ),
    ):
        transport.endpoint_failures[endpoint] = outage
        with pytest.raises(MilvusError):
            await coro
        transport.endpoint_failures.clear()

    async with (
        sqlite_kb_db() as (_, maker),
        milvus_session(maker, client) as session,
    ):
        transport.endpoint_failures["/v2/vectordb/entities/search"] = outage
        with pytest.raises(MilvusError):
            await MilvusVectorIndex().search(
                session,
                VectorQuery(
                    base_id=uuid7(),
                    vector=[1.0, 0.0, 0.0, 0.0],
                    limit=2,
                    model_tag="space:s1",
                ),
            )
        transport.endpoint_failures.clear()
        with pytest.raises(ValueError, match="一致"):
            await ingest_vectors.stage(
                session, uuid7(), uuid7(), 0, [[1.0, 0.0], [1.0]]
            )
        with pytest.raises(ValueError, match="一致"):
            await reembedding.put_vectors(
                session, uuid7(), [(uuid7(), [1.0, 0.0]), (uuid7(), [1.0])]
            )
    await client.dispose()


async def test_schema_facts_probe_and_container_app_worker_wiring(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 SchemaFacts 探测、一致性透传与容器/应用/worker 完整装配。

    Args: settings, monkeypatch。
    """
    client, transport = new_milvus_client()
    await client.ensure_collection(kb_chunk_collection_spec(384))
    await client.ensure_collection(kb_chunk_collection_spec(1536))
    facts = SchemaFacts()
    await read_milvus_schema_facts(client, facts, dimensions=1024)
    assert facts.vector_dimensions == 1024
    assert facts.max_dimensions == MILVUS_CAPABILITIES.max_dimensions
    assert facts.supported_dimensions == frozenset({384, 1536})

    transport.endpoint_failures["/v2/vectordb/collections/list"] = OSError(
        "network down"
    )
    unread_facts = SchemaFacts()
    await read_milvus_schema_facts(client, unread_facts, dimensions=1024)
    assert unread_facts.vector_dimensions == 0
    assert unread_facts.max_dimensions == 0
    transport.endpoint_failures.clear()

    milvus_settings = _milvus_settings(settings)
    assert isinstance(
        index_pair(milvus_settings, facts).vector, MilvusVectorIndex
    )
    assert isinstance(
        build_indexes(1024, vector_engine=PGVECTOR).vector, PgVectorIndex
    )
    assert isinstance(
        build_indexes(1024, vector_engine=MILVUS).vector, MilvusVectorIndex
    )

    cap_ok = capability_of(
        milvus_settings,
        lanes=ModelLanes(
            is_embedding_enabled=True,
            is_model_enabled=False,
            embedding_dimensions=384,
        ),
        max_dimensions=facts.max_dimensions,
    )
    assert cap_ok.index.vector == MILVUS
    assert cap_ok.index.reason == ""
    cap_too_wide = capability_of(
        milvus_settings,
        lanes=ModelLanes(
            is_embedding_enabled=True,
            is_model_enabled=False,
            embedding_dimensions=MILVUS_CAPABILITIES.max_dimensions + 1,
        ),
        max_dimensions=facts.max_dimensions,
    )
    assert "Milvus" in cap_too_wide.index.reason

    recorded_consistency: list[MilvusConsistencyLevel] = []

    def _capturing_milvus_client(
        *,
        dsn: str,
        profile: PoolProfile,
        search_consistency_level: MilvusConsistencyLevel = "Strong",
    ) -> AsyncMilvusClient:
        """捕获容器传入的检索一致性配置并构造真实客户端。

        Args: dsn, profile, search_consistency_level。
        """
        recorded_consistency.append(search_consistency_level)
        return AsyncMilvusClient(
            dsn=dsn,
            profile=profile,
            search_consistency_level=search_consistency_level,
        )

    monkeypatch.setattr(
        container_module, "AsyncMilvusClient", _capturing_milvus_client
    )
    container = build_container(milvus_settings)
    strong_container = build_container(
        milvus_settings.model_copy(
            update={"vector_search_consistency": "Strong"}
        )
    )
    assert recorded_consistency == ["Bounded", "Strong"]
    assert strong_container.vector_milvus_client is not None
    await strong_container.vector_milvus_client.dispose()
    await strong_container.platform.aclose()
    await strong_container.stream.close()
    await strong_container.cache.close()
    await strong_container.database.dispose()

    assert container.vector_database is None
    assert container.vector_milvus_client is not None
    surface = api_surface(container)
    assert "vector" in {probe.name for probe in surface.readiness_probes}
    hooks = {hook.name: hook for hook in surface.lifespan_hooks}
    assert "vector_milvus_client" in hooks
    assert hooks["vector_milvus_client"].shutdown_order == 99

    patched = replace(container, vector_milvus_client=client)
    patched_hooks = {
        hook.name: hook for hook in api_surface(patched).lifespan_hooks
    }
    schema_startup = patched_hooks["schema-facts"].startup
    assert schema_startup is not None
    await schema_startup()
    assert patched.schema.max_dimensions == MILVUS_CAPABILITIES.max_dimensions
    assert patched.schema.supported_dimensions == frozenset({384, 1536})

    class _FakeRelDb:
        """提供轻量内存会话上下文的关系库替身。"""

        def __init__(self, inner_session: AsyncSession) -> None:
            """绑定会话实例。Args: inner_session。"""
            self._inner = inner_session

        @asynccontextmanager
        async def session(self) -> AsyncGenerator[AsyncSession]:
            """产出预设会话实例。"""
            yield self._inner

        async def dispose(self) -> None:
            """占位释放关系库连接池。"""

    async with sqlite_kb_db() as (_, maker), maker() as raw_session:
        rel_db = cast(Database, _FakeRelDb(raw_session))
        factory = paired_session_factory(rel_db, None, milvus_client=client)
        async with factory() as bound_session:
            assert milvus_client_of(bound_session) is client
            assert is_milvus_vector(bound_session) is True
            assert is_split_vector(bound_session) is True
        sync_factory = get_sync_sessions(replace(patched, database=rel_db))
        async with sync_factory() as sync_session:
            assert milvus_client_of(sync_session) is client

        async def _noop_wait() -> None:
            """让出一次调度后立即结束的等待函数。"""
            await asyncio.sleep(0)

        runtime = build_runtime(patched, _noop_wait)
        assert len(runtime.consumers) == 2
        assert runtime.pool is not None
        runtime.pool.close()
        await run_until_stopped(
            WorkerRuntime(
                consumers=(),
                container=replace(patched, database=rel_db),
                wait=_noop_wait,
            )
        )
    assert transport.is_closed is True
    await container.vector_milvus_client.dispose()
    await container.database.dispose()

"""验证助手长期记忆 Milvus 仓储、惰性迁移补算、配置校验与容器装配契约。"""

from __future__ import annotations

import hashlib
import uuid
from collections.abc import AsyncGenerator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace
from typing import cast

import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from ai_assistant import container as assistant_container_module
from ai_assistant.app import api_surface
from ai_assistant.apps.chat.models import KnowledgeChunk
from ai_assistant.apps.chat.models.base import Base
from ai_assistant.apps.chat.services.advance_service import deps_of
from ai_assistant.apps.chat.services.memory import (
    ASSISTANT_MEMORY_PREFIX,
    Knowledge,
    MilvusLongTermStore,
    PgLongTermStore,
    assistant_memory_collection,
    assistant_memory_collection_spec,
)
from ai_assistant.apps.chat.services.memory.longterm import MAX_BACKFILL
from ai_assistant.apps.chat.services.tools.providers.memory import MemoryTools
from ai_assistant.apps.chat.services.tools.registry import (
    ProviderDeps,
    build_registry,
)
from ai_assistant.container import build_container
from ai_assistant.settings import Settings
from lib import vectors
from lib.db import (
    MILVUS_CAPABILITIES,
    AsyncMilvusClient,
    MilvusConsistencyLevel,
    PoolProfile,
)
from lib.utils.ids import uuid7
from llmcore.embedding_snapshot import EmbeddingBatch
from unit.milvus_fakes import InMemoryMilvusTransport, json_response

ALICE = "11111111-1111-4111-8111-111111111111"  # 测试用户甲标识
BOB = "22222222-2222-4222-8222-222222222222"  # 测试用户乙标识


@dataclass
class _FakeEmbedder:
    """可控制模型空间、维度与故障行为的长期记忆嵌入替身。"""

    is_ready: bool = True
    dimensions: int = 4
    is_broken: bool = False
    id: str = "fake"
    model: str = "embed-m1"
    fail_after_calls: int | None = None
    switch_to_model: str | None = None
    calls: list[int] = field(default_factory=list[int])

    @property
    def identity(self) -> str:
        """返回当前模型与维度对应的向量空间标识。"""
        return f"space-{self.model}-{self.dimensions}"

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """批量生成确定性测试向量并在配置时模拟故障。Args: texts。"""
        self.calls.append(len(texts))
        if self.switch_to_model is not None:
            self.model = self.switch_to_model
        if self.is_broken or (
            self.fail_after_calls is not None
            and len(self.calls) > self.fail_after_calls
        ):
            raise RuntimeError("嵌入端点不可用")
        produced: list[list[float]] = []
        for text in texts:
            if "冷机" in text:
                base_vec = [1.0, 0.0, 0.0, 0.0]
            elif "水泵" in text:
                base_vec = [0.0, 1.0, 0.0, 0.0]
            else:
                base_vec = [0.6, 0.8, 0.0, 0.0]
            vector = (base_vec + [0.1] * max(0, self.dimensions - 4))[
                : self.dimensions
            ]
            produced.append(vector)
        return produced

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """批量计算并返回附带空间标识的嵌入批次。Args: texts。"""
        current_identity = self.identity
        current_model = self.model
        return EmbeddingBatch(
            current_identity, current_model, await self.embed(texts)
        )


@asynccontextmanager
async def _sqlite_sessions() -> AsyncGenerator[
    tuple[
        AsyncEngine,
        async_sessionmaker[AsyncSession],
        object,
    ]
]:
    """创建仅含长期记忆表的内存 SQLite 异步会话工厂。"""
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    tables = [
        table
        for table in Base.metadata.sorted_tables
        if table.name == KnowledgeChunk.__tablename__
    ]
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: Base.metadata.create_all(
                bind=sync_conn.execution_options(
                    schema_translate_map={"assistant": None}
                ),
                tables=tables,
            )
        )
    maker = async_sessionmaker(
        engine.execution_options(schema_translate_map={"assistant": None}),
        expire_on_commit=False,
    )

    @asynccontextmanager
    async def opened() -> AsyncGenerator[AsyncSession]:
        """提供自动提交或异常回滚的异步数据库会话。"""
        async with maker() as session:
            try:
                yield session
            except Exception:
                await session.rollback()
                raise
            else:
                await session.commit()

    try:
        yield engine, maker, opened
    finally:
        await engine.dispose()


def _new_milvus() -> tuple[AsyncMilvusClient, InMemoryMilvusTransport]:
    """创建绑定内存传输层的 Milvus 异步客户端。"""
    transport = InMemoryMilvusTransport(
        initial_databases=("default", "digitaltwin")
    )
    client = AsyncMilvusClient(
        dsn="milvus+http://127.0.0.1:19530/digitaltwin",
        transport=transport,
    )
    return client, transport


def test_assistant_memory_collection_spec_matches_frozen_contract() -> None:
    """验证助手长期记忆 Milvus 集合名、字段、HNSW 与标量索引规格。"""
    assert ASSISTANT_MEMORY_PREFIX == "dt_assistant_memory_embeddings_"
    assert assistant_memory_collection(1536) == (
        "dt_assistant_memory_embeddings_1536"
    )
    spec = assistant_memory_collection_spec(1536)
    assert spec.name == "dt_assistant_memory_embeddings_1536"
    assert spec.primary_key_field == "chunk_id"
    assert [(item.name, item.data_type) for item in spec.fields] == [
        ("chunk_id", "VarChar"),
        ("scope", "VarChar"),
        ("owner_id", "VarChar"),
        ("embedding_space_id", "VarChar"),
        ("embedding_model", "VarChar"),
        ("embedding_checksum", "VarChar"),
        ("created_at_us", "Int64"),
        ("embedding", "FloatVector"),
    ]
    assert [
        (item.index_name, item.field_name, item.index_type, item.metric_type)
        for item in spec.indexes
    ] == [
        ("idx_asst_mem_hnsw", "embedding", "HNSW", "COSINE"),
        ("idx_asst_mem_scope", "scope", "INVERTED", None),
        ("idx_asst_mem_owner", "owner_id", "INVERTED", None),
        ("idx_asst_mem_space", "embedding_space_id", "INVERTED", None),
    ]
    for invalid in (0, -4, MILVUS_CAPABILITIES.max_dimensions + 1, True):
        with pytest.raises(ValueError, match="维度"):
            assistant_memory_collection_spec(invalid)


async def test_remember_search_and_three_way_isolation() -> None:
    """验证写入、无 bytea 副本、HNSW ef 下限、独立新客户端检索与三元隔离。"""
    client, transport = _new_milvus()
    embedder = _FakeEmbedder()
    async with _sqlite_sessions() as (_, maker, sessions):
        store = MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=client,
            embedder=embedder,  # pyright: ignore[reportArgumentType]
        )
        assert store.can_rank is True
        saved_alice = await store.remember(
            Knowledge(
                scope="user", owner_id=ALICE, title="冷机", body="冷机口径"
            )
        )
        saved_bob = await store.remember(
            Knowledge(scope="user", owner_id=BOB, title="冷机", body="冷机乙")
        )
        saved_proj = await store.remember(
            Knowledge(
                scope="project", owner_id=ALICE, title="冷机", body="冷机项目"
            )
        )
        assert saved_alice.is_searchable is True
        assert saved_bob.is_searchable is True
        assert saved_proj.is_searchable is True

        async with maker() as check_session:
            row = await check_session.get(
                KnowledgeChunk, uuid.UUID(saved_alice.id)
            )
            assert row is not None
            assert row.embedding is None
            assert row.embedding_space_id == embedder.identity
            assert row.embedding_checksum is not None

        report_alice = await store.search_report("冷机", "user", ALICE, 5)
        assert report_alice.is_complete is True
        assert report_alice.note == ""
        assert [hit.id for hit in report_alice.hits] == [saved_alice.id]
        search_reqs = [
            item
            for item in transport.requests
            if item.endpoint == "/v2/vectordb/entities/search"
        ]
        assert search_reqs
        search_params = cast(
            "dict[str, object]", search_reqs[-1].payload["searchParams"]
        )
        assert cast("dict[str, int]", search_params["params"])["ef"] >= 256

        hits_bob = await store.search("冷机", "user", BOB, 5)
        assert [hit.id for hit in hits_bob] == [saved_bob.id]

        hits_proj = await store.search("冷机", "project", ALICE, 5)
        assert [hit.id for hit in hits_proj] == [saved_proj.id]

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
            reader_store = MilvusLongTermStore(
                sessions=sessions,  # pyright: ignore[reportArgumentType]
                client=fresh_reader,
                embedder=embedder,  # pyright: ignore[reportArgumentType]
            )
            fresh_report = await reader_store.search_report(
                "冷机", "user", ALICE, 5
            )
            after_describe = sum(
                1
                for item in transport.requests
                if item.endpoint == "/v2/vectordb/collections/describe"
            )
            assert after_describe >= before_describe + 1
            assert fresh_report.is_complete is True
            assert [hit.id for hit in fresh_report.hits] == [saved_alice.id]
        finally:
            await fresh_reader.dispose()
    await client.dispose()


async def test_fail_open_when_embedder_or_milvus_fails() -> None:
    """验证嵌入失败、Milvus 写入失败及检索故障时均 fail-open 不崩溃。"""
    client, transport = _new_milvus()
    async with _sqlite_sessions() as (_, maker, sessions):
        broken_embed_store = MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=client,
            embedder=_FakeEmbedder(
                is_broken=True
            ),  # pyright: ignore[reportArgumentType]
        )
        saved_no_emb = await broken_embed_store.remember(
            Knowledge(scope="user", owner_id=ALICE, title="无嵌入", body="正文")
        )
        assert saved_no_emb.is_searchable is False
        no_emb_report = await broken_embed_store.search_report(
            "正文", "user", ALICE, 5
        )
        assert no_emb_report.hits == []
        assert no_emb_report.is_complete is False

        transport.endpoint_failures["/v2/vectordb/entities/upsert"] = (
            json_response(code=500, message="internal error", status_code=503)
        )
        healthy_store = MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=client,
            embedder=_FakeEmbedder(),  # pyright: ignore[reportArgumentType]
        )
        saved_milvus_down = await healthy_store.remember(
            Knowledge(
                scope="user", owner_id=ALICE, title="水泵", body="降级保存正文"
            )
        )
        assert saved_milvus_down.is_searchable is False
        async with maker() as check_session:
            stored = await check_session.get(
                KnowledgeChunk, uuid.UUID(saved_milvus_down.id)
            )
            assert stored is not None
            assert stored.body == "降级保存正文"
            assert stored.embedding_space_id is None
            assert stored.embedding_checksum is None

        transport.endpoint_failures.clear()
        transport.endpoint_failures["/v2/vectordb/entities/search"] = (
            json_response(code=500, message="search outage", status_code=503)
        )
        outage_report = await healthy_store.search_report(
            "水泵", "user", ALICE, 5
        )
        assert outage_report.hits == []
        assert outage_report.is_complete is False
        assert "向量库暂不可用" in outage_report.note
    await client.dispose()


async def test_lazy_backfill_bytea_zero_cost_migration_and_max_backfill() -> (
    None
):
    """验证历史 bytea 零模型迁移与超出 MAX_BACKFILL 时的补算完整性标记。"""
    client, _ = _new_milvus()
    embedder = _FakeEmbedder()
    async with _sqlite_sessions() as (_, maker, sessions):
        legacy_vec = [1.0, 0.0, 0.0, 0.0]
        encoded = vectors.encode(legacy_vec)
        checksum = hashlib.sha256(encoded).hexdigest()
        legacy_id = uuid7()
        async with maker() as session:
            session.add(
                KnowledgeChunk(
                    id=legacy_id,
                    scope="user",
                    owner_id=ALICE,
                    title="冷机",
                    body="历史字节向量记录",
                    embedding=encoded,
                    embedding_space_id=embedder.identity,
                    embedding_model=embedder.model,
                    dimensions=4,
                    embedding_checksum=checksum,
                )
            )
            await session.commit()

        store = MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=client,
            embedder=embedder,  # pyright: ignore[reportArgumentType]
        )
        migrated_report = await store.search_report("冷机", "user", ALICE, 5)
        assert migrated_report.is_complete is True
        assert [hit.id for hit in migrated_report.hits] == [str(legacy_id)]
        assert embedder.calls == [1]

        async with maker() as check_session:
            row = await check_session.get(KnowledgeChunk, legacy_id)
            assert row is not None
            assert row.embedding is None

        total_pending = MAX_BACKFILL + 3
        async with maker() as session:
            for item_number in range(total_pending):
                session.add(
                    KnowledgeChunk(
                        id=uuid7(),
                        scope="user",
                        owner_id=BOB,
                        title=f"冷机-{item_number}",
                        body="待补算正文",
                    )
                )
            await session.commit()

        first_report = await store.search_report("冷机", "user", BOB, 5)
        assert first_report.is_complete is False
        assert first_report.note != ""
        assert len(first_report.hits) == 5

        second_report = await store.search_report("冷机", "user", BOB, 5)
        assert second_report.is_complete is True
        assert second_report.note == ""
    await client.dispose()


async def test_checksum_mismatch_and_space_switch_rejection() -> None:
    """验证校验和不匹配命中被剔除以及空间切换时拒绝旧空间结果。"""
    client, transport = _new_milvus()
    embedder = _FakeEmbedder()
    async with _sqlite_sessions() as (_, _, sessions):
        store = MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=client,
            embedder=embedder,  # pyright: ignore[reportArgumentType]
        )
        saved = await store.remember(
            Knowledge(
                scope="user", owner_id=ALICE, title="冷机", body="正常条目"
            )
        )
        stored_col = transport.databases["digitaltwin"][
            assistant_memory_collection(4)
        ]
        stored_col.rows[saved.id]["embedding_checksum"] = "tampered-checksum"

        tampered_report = await store.search_report("冷机", "user", ALICE, 5)
        assert tampered_report.hits == []
        assert tampered_report.is_complete is True

        switching = _FakeEmbedder(model="old-m", switch_to_model="new-m")
        switching_store = MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=client,
            embedder=switching,  # pyright: ignore[reportArgumentType]
        )
        switched_saved = await switching_store.remember(
            Knowledge(scope="user", owner_id=ALICE, title="水泵", body="切换中")
        )
        assert switched_saved.is_searchable is False

        switching_search = _FakeEmbedder(model="m-a", switch_to_model="m-b")
        search_report = await MilvusLongTermStore(
            sessions=sessions,  # pyright: ignore[reportArgumentType]
            client=client,
            embedder=switching_search,  # pyright: ignore[reportArgumentType]
        ).search_report("水泵", "user", ALICE, 5)
        assert search_report.hits == []
        assert search_report.is_complete is False
        assert "向量空间已切换" in search_report.note
    await client.dispose()


async def test_assistant_settings_fail_closed_and_container_app_registry_wiring(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证助手配置 fail-closed、一致性透传与容器/应用/注册表装配。

    Args: settings, monkeypatch。
    """
    mysql_no_vec = Settings(
        db_engine="mysql",
        db_host="127.0.0.1",
        db_user="dt",
        db_password=SecretStr("pw"),
        db_name="dt_db",
        redis_host="127.0.0.1",
        edge_signing_secret=SecretStr("s" * 32),
        edge_service_key=SecretStr("k" * 32),
    )
    assert mysql_no_vec.vector_engine == "pgvector"
    assert mysql_no_vec.has_dedicated_vector_db() is False

    with pytest.raises(ValidationError):
        Settings(
            db_host="127.0.0.1",
            db_user="dt",
            db_password=SecretStr("pw"),
            db_name="dt_db",
            redis_host="127.0.0.1",
            edge_signing_secret=SecretStr("s" * 32),
            edge_service_key=SecretStr("k" * 32),
            vector_engine="milvus",
        )

    milvus_settings = settings.model_copy(
        update={
            "vector_engine": "milvus",
            "vector_host": "127.0.0.1",
            "vector_port": 19530,
            "vector_user": "root",
            "vector_password": SecretStr("secret-token"),
            "vector_db": "digitaltwin",
        }
    )
    recorded_consistency: list[MilvusConsistencyLevel] = []

    def _capturing_vector_client(
        *,
        dsn: str,
        profile: PoolProfile,
        search_consistency_level: MilvusConsistencyLevel = "Strong",
    ) -> AsyncMilvusClient:
        """捕获容器装配传入的一致性参数并构造真实客户端。

        Args: dsn, profile, search_consistency_level。
        """
        recorded_consistency.append(search_consistency_level)
        return AsyncMilvusClient(
            dsn=dsn,
            profile=profile,
            search_consistency_level=search_consistency_level,
        )

    monkeypatch.setattr(
        assistant_container_module,
        "AsyncMilvusClient",
        _capturing_vector_client,
    )
    container = build_container(milvus_settings)
    strong_container = build_container(
        milvus_settings.model_copy(
            update={"vector_search_consistency": "Strong"}
        )
    )
    assert recorded_consistency == ["Bounded", "Strong"]
    assert strong_container.vector_client is not None
    await strong_container.vector_client.dispose()
    await strong_container.attachments.close()
    await strong_container.mcp.client.close()
    await strong_container.platform.close()
    await strong_container.auth.close()
    await strong_container.cache.close()
    await strong_container.database.dispose()

    assert container.vector_client is not None
    surface = api_surface(container)
    probes = {probe.name: probe for probe in surface.readiness_probes}
    assert "vector" in probes
    hooks = {hook.name: hook for hook in surface.lifespan_hooks}
    assert "vector_client" in hooks
    assert hooks["vector_client"].shutdown_order == 99

    pg_container = build_container(settings)
    assert pg_container.vector_client is None
    assert "vector" not in {
        probe.name for probe in api_surface(pg_container).readiness_probes
    }

    client, _ = _new_milvus()
    async with _sqlite_sessions() as (_, _, sessions):
        milvus_registry = build_registry(
            ProviderDeps(
                sessions=sessions,  # pyright: ignore[reportArgumentType]
                vector_client=client,
            )
        )
        pg_registry = build_registry(
            ProviderDeps(
                sessions=sessions,  # pyright: ignore[reportArgumentType]
                vector_client=None,
            )
        )
        milvus_provider = next(
            one
            for one in milvus_registry.providers
            if isinstance(one, MemoryTools)
        )
        pg_provider = next(
            one for one in pg_registry.providers if isinstance(one, MemoryTools)
        )
        assert isinstance(milvus_provider.store, MilvusLongTermStore)
        assert isinstance(pg_provider.store, PgLongTermStore)

    advance_deps = deps_of(
        replace(container, vector_client=client),
        headers={},
    )
    assert advance_deps.server_tools is not None

    await client.dispose()
    await container.vector_client.dispose()
    await container.attachments.close()
    await container.mcp.client.close()
    await container.platform.close()
    await container.auth.close()
    await container.cache.close()
    await container.database.dispose()
    await pg_container.attachments.close()
    await pg_container.mcp.client.close()
    await pg_container.platform.close()
    await pg_container.auth.close()
    await pg_container.cache.close()
    await pg_container.database.dispose()

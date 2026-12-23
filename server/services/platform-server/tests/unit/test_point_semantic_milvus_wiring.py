"""验证平台点位 Milvus 服务降级、提交后清理、工作器与容器装配契约。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import AsyncMilvusClient, MilvusConsistencyLevel
from platform_server.ai_client import AiClient
from platform_server.app import _hooks, _probes, _selfcheck
from platform_server.apps.collect.api import point_embeddings, point_matches
from platform_server.apps.collect.crud import point_semantic
from platform_server.apps.collect.crud.point_semantic_milvus import (
    POINT_META_COLLECTION,
    milvus_save_many,
    purge_point_embeddings_milvus,
)
from platform_server.apps.collect.crud.point_semantic_split import (
    build_point_content,
)
from platform_server.apps.collect.deps import get_manage_context
from platform_server.apps.collect.models import (
    CollectPoint,
    CollectPointEmbeddingState,
    CollectSource,
)
from platform_server.apps.collect.schemas.point_search import (
    PointEmbeddingRebuildIn,
)
from platform_server.apps.collect.services import (
    audit,
    point_embedding_state,
    point_index_worker,
    point_search,
    point_service,
    source_service,
)
from platform_server.apps.collect.services.point_embedding import (
    PointEmbeddingProfile,
)
from platform_server.apps.collect.services.point_index_worker import (
    PointIndexWorker,
)
from platform_server.apps.collect.services.point_search import PointSearch
from platform_server.container import build_container
from platform_server.settings import Settings
from platform_server.worker import _point_consumers
from platform_server.worker import selfcheck as worker_selfcheck
from unit.collect_sqlite_fakes import (
    CollectSqliteSessions,
    make_collect_point,
    make_collect_source,
    open_collect_sqlite,
    sqlite_upsert_do_nothing,
)
from unit.milvus_fakes import (
    RecordedMilvusRequest,
    build_in_memory_milvus_client,
    json_response,
)

ACTOR = audit.AuditActor(  # 删除服务测试审计主体
    id=uuid.uuid4(), source_ip="127.0.0.1", trace_id="wiring-1"
)
PROFILE_4D = PointEmbeddingProfile(  # 4 维测试嵌入配置
    client=AiClient("http://ai.test", SecretStr("k" * 32)),
    signature="sig-v1",
    purpose="platform.embedding",
    provider_name="local",
    model_name="embed-4d",
    dimensions=4,
)
PROFILE_8D = PointEmbeddingProfile(  # 8 维测试嵌入配置
    client=AiClient("http://ai.test", SecretStr("k" * 32)),
    signature="sig-v2",
    purpose="platform.embedding",
    provider_name="local",
    model_name="embed-8d",
    dimensions=8,
)


def _milvus_settings(
    *,
    has_ai: bool = True,
    search_consistency: MilvusConsistencyLevel | None = None,
) -> Settings:
    """构造启用 Milvus 独立向量引擎的平台服务配置。

    Args: has_ai, search_consistency。
    """
    base: dict[str, Any] = {
        "db_engine": "postgresql",
        "db_host": "127.0.0.1",
        "db_user": "dt",
        "db_password": SecretStr("dt-pass"),
        "db_name": "dt",
        "vector_engine": "milvus",
        "sqlserver_host": "127.0.0.1",
        "sqlserver_user": "sa",
        "sqlserver_password": SecretStr("sa-pass"),
        "sqlserver_database": "ems",
        "redis_host": "127.0.0.1",
        "edge_signing_secret": SecretStr("x" * 32),
        "edge_service_key": SecretStr("y" * 32),
        "collect_credential_secret": SecretStr("c" * 32),
        "objectstore_endpoint": "http://127.0.0.1:9000",
        "objectstore_bucket": "dt-unit",
        "objectstore_access_key": SecretStr("ak-unit"),
        "objectstore_secret_key": SecretStr("sk-0123456789abcdef"),
    }
    if search_consistency is not None:
        base["vector_search_consistency"] = search_consistency
    if has_ai:
        base.update(
            {
                "ai_base_url": "http://ai-server:8006",
                "vector_host": "127.0.0.1",
                "vector_port": 19530,
                "vector_user": "root",
                "vector_password": SecretStr("Milvus"),
                "vector_db": "digitaltwin",
            }
        )
    return Settings(**base)


@pytest.fixture
async def collect_db(
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[CollectSqliteSessions]:
    """准备带 SQLite 幂等补丁的采集内存数据库夹具。Args: monkeypatch。"""
    monkeypatch.setattr(
        point_semantic, "upsert_do_nothing", sqlite_upsert_do_nothing
    )
    sessions = await open_collect_sqlite()
    try:
        yield sessions
    finally:
        await sessions.dispose()


async def _seed_two_sources(
    sessions: CollectSqliteSessions,
) -> tuple[CollectSource, CollectSource, list[CollectPoint]]:
    """向内存关系库写入两个数据源及三个采集点位。Args: sessions。"""
    source_a = make_collect_source(code="plc-a", name="一号冷站 PLC")
    source_b = make_collect_source(
        code="plc-b", name="二号空压站 PLC", description="压缩空气源"
    )
    async with sessions.session() as session:
        session.add_all([source_a, source_b])
        await session.flush()
        points = [
            make_collect_point(
                source_a.id,
                code="CHW_SUPPLY",
                name="冷冻水供水温度",
                description="一号冷机出口水温",
            ),
            make_collect_point(
                source_a.id,
                code="CHW_RETURN",
                name="冷冻水回水温度",
                description="一号冷机回水温",
            ),
            make_collect_point(
                source_b.id,
                code="AIR_PRESS",
                name="压缩空气总管压力",
                description="主管道供气压力",
                unit="kPa",
            ),
        ]
        session.add_all(points)
        await session.flush()
    return source_a, source_b, points


async def test_purge_and_service_post_commit_cleanup(
    collect_db: CollectSqliteSessions,
) -> None:
    """验证删点与删源提交后清理跨维度向量与元数据，且 Milvus 故障不阻塞删除。

    Args: collect_db。
    """
    should_fail_delete = False

    def fail_delete(
        recorded: RecordedMilvusRequest,
    ) -> tuple[int, bytes] | BaseException | None:
        """按开关使删除请求触发连接失败。Args: recorded。"""
        if should_fail_delete and recorded.endpoint.endswith(
            "/entities/delete"
        ):
            return OSError("milvus unreachable")
        return None

    client, transport = build_in_memory_milvus_client(on_request=fail_delete)
    source_a, source_b, points = await _seed_two_sources(collect_db)

    await purge_point_embeddings_milvus(client, [points[0].id])
    await purge_point_embeddings_milvus(client, [])

    async with collect_db.session() as session:
        batch = await point_semantic.pending(
            session, "sig-v1", vector_client=client
        )
        by_id = {item.point_id: item for item in batch}
        await point_semantic.save(
            session,
            by_id[points[0].id],
            "sig-v1",
            [1.0, 0.0, 0.0, 0.0],
            vector_client=client,
        )
        await point_semantic.save(
            session,
            by_id[points[1].id],
            "sig-v1",
            [0.5] * 8,
            vector_client=client,
        )
        await point_semantic.save(
            session,
            by_id[points[2].id],
            "sig-v1",
            None,
            vector_client=client,
        )

    async def zero_refs(_session: AsyncSession, _keys: Any) -> dict[str, int]:
        """返回零台账列引用计数。Args: _session, _keys。"""
        return {}

    async with collect_db.session() as session:
        await point_service.delete_point(
            session,
            point_id=points[0].id,
            ledger_references=zero_refs,
            actor=ACTOR,
            is_forced=True,
            vector_client=client,
        )
    assert str(points[0].id) not in transport.collection_rows(
        "dt_point_embeddings_4"
    )
    assert str(points[0].id) not in transport.collection_rows(
        POINT_META_COLLECTION
    )

    async with collect_db.session() as session:
        await source_service.delete_source(
            session,
            source_id=source_a.id,
            actor=ACTOR,
            is_forced=True,
            vector_client=client,
        )
    assert str(points[1].id) not in transport.collection_rows(
        "dt_point_embeddings_8"
    )
    assert str(points[1].id) not in transport.collection_rows(
        POINT_META_COLLECTION
    )

    should_fail_delete = True
    async with collect_db.session() as session:
        deleted = await point_service.delete_points(
            session,
            point_ids=[points[2].id],
            ledger_references=zero_refs,
            actor=ACTOR,
            is_forced=True,
            vector_client=client,
        )
        assert deleted == 1
        remaining = await session.scalar(
            select(CollectPoint.id).where(CollectPoint.id == points[2].id)
        )
        assert remaining is None

    async with collect_db.session() as session:
        session.add(
            make_collect_point(source_b.id, code="EXTRA_P", name="额外测点")
        )
        await session.flush()
    async with collect_db.session() as session:
        await source_service.delete_source(
            session,
            source_id=source_b.id,
            actor=ACTOR,
            is_forced=True,
            vector_client=client,
        )
        assert (
            await session.scalar(
                select(CollectSource.id).where(CollectSource.id == source_b.id)
            )
            is None
        )


async def test_point_search_worker_and_state_milvus_degradation(
    collect_db: CollectSqliteSessions,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证搜索服务降级、索引工作器对账与重建状态编排完整透传 Milvus 客户端。

    Args: collect_db, monkeypatch。
    """
    mode = "ok"

    def fault_hook(
        recorded: RecordedMilvusRequest,
    ) -> tuple[int, bytes] | BaseException | None:
        """按模式在检索或计数端点注入超时或不可用错误。Args: recorded。"""
        if mode == "timeout" and recorded.endpoint.endswith("/entities/search"):
            return json_response(
                code=1800, message="deadline exceeded", status_code=504
            )
        if mode == "down":
            return OSError("milvus down")
        return None

    client, transport = build_in_memory_milvus_client(on_request=fault_hook)
    await _seed_two_sources(collect_db)

    active_profile = PROFILE_4D
    should_fail_embed = False

    async def fake_profile(_ai: object) -> PointEmbeddingProfile:
        """返回当前激活测试嵌入配置。Args: _ai。"""
        return active_profile

    async def fake_embed(
        profile: PointEmbeddingProfile, texts: list[str]
    ) -> list[list[float]]:
        """按配置维度生成确定性单位向量或抛出失败。Args: profile, texts。"""
        if should_fail_embed:
            raise RuntimeError("embed failed")
        dim = profile.dimensions or 4
        return [[1.0] + [0.0] * (dim - 1) for _ in texts]

    monkeypatch.setattr(point_search, "load_profile", fake_profile)
    monkeypatch.setattr(point_search, "embed_texts", fake_embed)
    monkeypatch.setattr(point_index_worker, "load_profile", fake_profile)
    monkeypatch.setattr(point_index_worker, "embed_texts", fake_embed)
    monkeypatch.setattr(point_embedding_state, "load_profile", fake_profile)

    fake_ai = AiClient("http://ai.test", SecretStr("k" * 32))
    worker = PointIndexWorker(
        database=collect_db, ai=fake_ai, vector_client=client
    )
    assert await worker.run_once() == 3

    status_ready = await point_embedding_state.read_status(
        collect_db, fake_ai, vector_client=client
    )
    assert status_ready.status == "ready"
    assert status_ready.indexed_points == 3

    searcher = PointSearch(
        database=collect_db, ai=fake_ai, vector_client=client
    )
    hybrid = await searcher.search("CHW_SUPPLY", None, 6)
    assert hybrid.mode == "hybrid"
    assert hybrid.items[0].code == "CHW_SUPPLY"
    assert hybrid.pending_count == 0

    mode = "timeout"
    transport.requests.clear()
    timed_out = await searcher.search("CHW_SUPPLY", None, 6)
    assert timed_out.mode == "keyword"
    assert timed_out.note is not None
    assert "超时" in timed_out.note
    assert [item.code for item in timed_out.items] == ["CHW_SUPPLY"]
    assert not any(
        entry.endpoint.endswith("/entities/query")
        for entry in transport.requests
    )

    mode = "down"
    degraded = await searcher.search("CHW_SUPPLY", None, 6)
    assert degraded.mode == "keyword"
    assert degraded.note is not None
    assert "暂不可用" in degraded.note
    assert [item.code for item in degraded.items] == ["CHW_SUPPLY"]

    mode = "ok"
    active_profile = PROFILE_8D
    rebuilt = await point_embedding_state.trigger_rebuild(
        collect_db,
        fake_ai,
        actor="admin",
        mode="full",
        vector_client=client,
    )
    assert rebuilt.rebuild_epoch == 1
    assert rebuilt.pending_points == 3

    async with collect_db.session() as session:
        existing_source = await session.scalar(select(CollectSource).limit(1))
        assert existing_source is not None
        session.add(
            make_collect_point(
                existing_source.id, code="NEW_FAIL", name="新建待重试点位"
            )
        )
        await session.flush()

    should_fail_embed = True
    with pytest.raises(RuntimeError, match="embed failed"):
        await worker.run_once()
    failed_status = await point_embedding_state.read_status(
        collect_db, fake_ai, vector_client=client
    )
    assert failed_status.failed_points == 1
    assert len(transport.collection_rows("dt_point_embeddings_4")) == 3

    retried = await point_embedding_state.trigger_rebuild(
        collect_db,
        fake_ai,
        actor="admin",
        mode="retry_failed",
        vector_client=client,
    )
    assert retried.rebuild_epoch == 1
    should_fail_embed = False
    assert await worker.run_once() == 4
    final_status = await point_embedding_state.read_status(
        collect_db, fake_ai, vector_client=client
    )
    assert final_status.status == "ready"
    assert final_status.indexed_points == 4
    assert len(transport.collection_rows("dt_point_embeddings_8")) == 4
    assert len(transport.collection_rows("dt_point_embeddings_4")) == 0


async def test_bootstrap_runtime_state_with_milvus(
    collect_db: CollectSqliteSessions,
) -> None:
    """验证无状态记录时从 Milvus 主导签名引导待重建状态。Args: collect_db。"""
    client, _transport = build_in_memory_milvus_client()
    source_a, _source_b, points = await _seed_two_sources(collect_db)
    point_hash = build_point_content(points[0], source_a)[1]

    async with collect_db.session() as session:
        await milvus_save_many(
            session,
            client,
            [(points[0].id, point_hash, None)],
            "sig-legacy",
            [[1.0, 0.0, 0.0, 0.0]],
        )
        runtime = await point_embedding_state.resolve_runtime_state(
            session,
            PROFILE_4D,
            should_bootstrap=True,
            vector_client=client,
        )
        assert runtime.active_signature == "sig-legacy"
        assert runtime.is_rebuild_required is True
        saved_state = await session.scalar(
            select(CollectPointEmbeddingState).where(
                CollectPointEmbeddingState.scope == "default"
            )
        )
        assert saved_state is not None
        assert saved_state.active_signature == "sig-legacy"


async def test_container_app_worker_and_api_wiring_for_milvus(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 Milvus 模式下容器装配、就绪探针、关停钩子、自检与路由透传。

    Args: monkeypatch。
    """
    container = build_container(_milvus_settings(has_ai=True))
    try:
        assert container.vector_database is None
        assert isinstance(container.vector_milvus_client, AsyncMilvusClient)
        assert (
            container.vector_milvus_client._search_consistency_level
            == "Bounded"
        )
        assert [probe.name for probe in _probes(container)] == [
            "postgres",
            "vector",
        ]
        hook_names = [
            hook.name for hook in _hooks(container) if hook.shutdown is not None
        ]
        assert "vector_milvus_client" in hook_names
        assert "vector_database" not in hook_names

        consumers = _point_consumers(container)
        assert len(consumers) == 1
        index_worker = cast("PointIndexWorker", consumers[0])
        assert index_worker.vector_client is container.vector_milvus_client
        assert index_worker.vector_database is None

        built_search = point_matches.point_search(container, semantic=True)
        assert built_search.vector_client is container.vector_milvus_client
        assert (
            point_embeddings.point_vector_client(container)
            is container.vector_milvus_client
        )

        read_calls: list[AsyncMilvusClient | None] = []
        rebuild_calls: list[AsyncMilvusClient | None] = []

        async def fake_read_status(
            _db: Any,
            _ai: Any,
            *,
            vector_database: Any = None,
            vector_client: AsyncMilvusClient | None = None,
        ) -> Any:
            """捕获状态查询透传的 Milvus 客户端。

            Args: _db, _ai, vector_database, vector_client。
            """
            del vector_database
            read_calls.append(vector_client)
            return cast("Any", {"status": "ready"})

        async def fake_trigger_rebuild(
            _db: Any,
            _ai: Any,
            *,
            actor: str,
            mode: str = "full",
            wake: Any = None,
            vector_database: Any = None,
            vector_client: AsyncMilvusClient | None = None,
        ) -> Any:
            """捕获重建触发透传的 Milvus 客户端。

            Args: _db, _ai, actor, mode, wake, vector_database, vector_client。
            """
            del actor, mode, wake, vector_database
            rebuild_calls.append(vector_client)
            return cast("Any", {"status": "rebuilding"})

        monkeypatch.setattr(
            point_embeddings.state_service, "read_status", fake_read_status
        )
        monkeypatch.setattr(
            point_embeddings.state_service,
            "trigger_rebuild",
            fake_trigger_rebuild,
        )

        caller = cast("Any", type("Caller", (), {"user_id": uuid.uuid4()})())
        await point_embeddings.read_status(container, caller)
        assert read_calls == [container.vector_milvus_client]

        class _FakeGate:
            """直接执行 action 的最小写入门控桩。"""

            def __init__(self, caller_ref: Any) -> None:
                """绑定调用者。Args: caller_ref。"""
                self.caller = caller_ref

            async def run_once(
                self, *, endpoint: str, model: Any, action: Any
            ) -> Any:
                """执行重建动作。Args: endpoint, model, action。"""
                del endpoint, model
                return await action()

        await point_embeddings.rebuild_embeddings(
            container,
            cast("Any", _FakeGate(caller)),
            PointEmbeddingRebuildIn(mode="retry_failed"),
        )
        assert rebuild_calls == [container.vector_milvus_client]

        fake_request = cast("Any", type("Req", (), {"client": None})())
        fake_session = cast("AsyncSession", object())
        write_context = await get_manage_context(
            fake_request,
            container,
            caller,
            None,
            fake_session,
            fake_session,
        )
        assert write_context.vector_client is container.vector_milvus_client

        object.__setattr__(
            container.database, "ping", AsyncMock(return_value=True)
        )
        object.__setattr__(
            container.ac_source, "ping", AsyncMock(return_value=True)
        )
        object.__setattr__(
            container.stream, "ping", AsyncMock(return_value=True)
        )
        object.__setattr__(
            container.vector_milvus_client,
            "ping",
            AsyncMock(return_value=False),
        )
        await _selfcheck(container)
        await worker_selfcheck(container)
    finally:
        await container.close()

    strong_container = build_container(
        _milvus_settings(has_ai=True, search_consistency="Strong")
    )
    try:
        assert strong_container.vector_milvus_client is not None
        assert (
            strong_container.vector_milvus_client._search_consistency_level
            == "Strong"
        )
    finally:
        await strong_container.close()

    no_ai_container = build_container(_milvus_settings(has_ai=False))
    try:
        assert no_ai_container.vector_database is None
        assert no_ai_container.vector_milvus_client is None
        assert [probe.name for probe in _probes(no_ai_container)] == [
            "postgres"
        ]
    finally:
        await no_ai_container.close()

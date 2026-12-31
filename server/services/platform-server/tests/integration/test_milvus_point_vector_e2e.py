"""验证平台点位语义索引在真实 Milvus 2.5 或离线内存传输层下的端到端契约。"""

from __future__ import annotations

import os
import socket
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession
from unit.collect_sqlite_fakes import (
    CollectSqliteSessions,
    make_collect_point,
    make_collect_source,
    open_collect_sqlite,
    sqlite_upsert_do_nothing,
)
from unit.milvus_fakes import build_in_memory_milvus_client

from lib.db import AsyncMilvusClient, PoolProfile
from platform_server.ai_client import AiClient
from platform_server.apps.collect.crud import point_semantic
from platform_server.apps.collect.crud.point_semantic_milvus import (
    POINT_META_COLLECTION,
    point_embedding_collection,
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

_MILVUS_HOST = os.environ.get("MILVUS_TEST_HOST", "127.0.0.1")  # 测试实例主机
_MILVUS_PORT = int(os.environ.get("MILVUS_TEST_PORT", "19530"))  # 测试实例端口
_MILVUS_USER = os.environ.get("MILVUS_TEST_USER", "")  # 可选测试认证用户名
_MILVUS_PASSWORD = os.environ.get("MILVUS_TEST_PASSWORD", "")  # 可选认证口令
_E2E_POOL = PoolProfile(  # 端到端测试连接池配置
    pool_size=4,
    max_overflow=0,
    connect_timeout_s=5.0,
    statement_timeout_ms=15_000,
)
_ACTOR = audit.AuditActor(  # 测试删除操作审计主体
    id=uuid.uuid4(), source_ip="127.0.0.1", trace_id="milvus-e2e"
)


def _is_milvus_reachable(host: str, port: int) -> bool:
    """探测目标 Milvus REST 端口是否可达。Args: host, port。"""
    try:
        with socket.create_connection((host, port), timeout=0.5):
            return True
    except OSError:
        return False


def _live_base_dsn() -> str:
    """按环境变量拼装真实 Milvus 连接基础地址。"""
    if _MILVUS_USER and _MILVUS_PASSWORD:
        return (
            f"milvus+http://{_MILVUS_USER}:{_MILVUS_PASSWORD}"
            f"@{_MILVUS_HOST}:{_MILVUS_PORT}"
        )
    return f"milvus+http://{_MILVUS_HOST}:{_MILVUS_PORT}"


@asynccontextmanager
async def _ephemeral_milvus_clients() -> (
    AsyncIterator[tuple[AsyncMilvusClient, AsyncMilvusClient]]
):
    """创建写客户端与全新独立读客户端，无容器时自动回退离线内存传输层。"""
    is_live = _is_milvus_reachable(_MILVUS_HOST, _MILVUS_PORT)
    if os.getenv("MILVUS_REQUIRE_LIVE") == "1":
        assert is_live is True
    if not is_live:
        writer_client, transport = build_in_memory_milvus_client()
        reader_client = AsyncMilvusClient(
            dsn="milvus+http://127.0.0.1:19530/digitaltwin",
            profile=_E2E_POOL,
            search_consistency_level="Strong",
            transport=transport,
        )
        try:
            yield writer_client, reader_client
        finally:
            await reader_client.dispose()
            await writer_client.dispose()
        return
    db_name = f"dt_plat_e2e_{uuid.uuid4().hex[:10]}"
    base_dsn = _live_base_dsn()
    root_client = AsyncMilvusClient(dsn=base_dsn, profile=_E2E_POOL)
    writer_client = AsyncMilvusClient(
        dsn=f"{base_dsn}/{db_name}",
        profile=_E2E_POOL,
        search_consistency_level="Strong",
    )
    reader_client = AsyncMilvusClient(
        dsn=f"{base_dsn}/{db_name}",
        profile=_E2E_POOL,
        search_consistency_level="Strong",
    )
    try:
        assert await root_client.ping() is True
        await root_client.ensure_database(db_name)
        yield writer_client, reader_client
    finally:
        await reader_client.dispose()
        for collection_name in await writer_client.list_collections():
            await writer_client.drop_collection(collection_name)
        await writer_client.dispose()
        await root_client.dispose()


def _unit_vector_4d(text_value: str) -> list[float]:
    """按点位或查询文本生成归一化 4 维测试向量。Args: text_value。"""
    if "供水" in text_value or "冷媒出口" in text_value:
        return [1.0, 0.0, 0.0, 0.0]
    if "回水" in text_value:
        return [0.0, 1.0, 0.0, 0.0]
    if "压力" in text_value or "气压" in text_value:
        return [0.0, 0.0, 1.0, 0.0]
    return [0.0, 0.0, 0.0, 1.0]


def _unit_vector_8d(text_value: str) -> list[float]:
    """按点位或查询文本生成归一化 8 维测试向量。Args: text_value。"""
    if "供水" in text_value or "冷媒出口" in text_value:
        return [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
    if "回水" in text_value:
        return [0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
    if "压力" in text_value or "气压" in text_value:
        return [0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0]
    return [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0]


async def _zero_ledger_refs(
    _session: AsyncSession, _node_keys: Any
) -> dict[str, int]:
    """返回空台账引用映射以供点位删除端到端测试使用。

    Args: _session, _node_keys。
    """
    return {}


async def _assert_initial_index_and_cooldown_retry(
    sessions: CollectSqliteSessions,
    clients: tuple[AsyncMilvusClient, AsyncMilvusClient],
    fake_ai: AiClient,
    state: dict[str, Any],
    sources: tuple[uuid.UUID, uuid.UUID],
) -> None:
    """验证初始索引、全新读客户端混合检索过滤、60 秒冷却与失败重试恢复。

    Args: sessions, clients, fake_ai, state, sources。
    """
    writer_client, reader_client = clients
    source_chiller_id, source_air_id = sources
    worker = PointIndexWorker(
        database=sessions, ai=fake_ai, vector_client=writer_client
    )
    searcher = PointSearch(
        database=sessions, ai=fake_ai, vector_client=reader_client
    )

    assert await worker.run_once() == 3
    ready = await point_embedding_state.read_status(
        sessions, fake_ai, vector_client=reader_client
    )
    assert ready.status == "ready"
    assert ready.indexed_points == 3
    assert ready.pending_points == 0

    semantic_only = await searcher.search("冷媒出口", None, 6)
    assert semantic_only.mode == "hybrid"
    assert [item.code for item in semantic_only.items] == ["CHW_OUT"]
    assert semantic_only.pending_count == 0

    filtered = await searcher.search("气压", source_air_id, 6)
    assert filtered.mode == "hybrid"
    assert [item.code for item in filtered.items] == ["AIR_MAIN_P"]

    wrong_source = await searcher.search("气压", source_chiller_id, 6)
    assert wrong_source.mode == "hybrid"
    assert wrong_source.items == []

    async with sessions.session() as session:
        retry_point = make_collect_point(
            source_chiller_id,
            code="CHW_FLOW",
            name="冷冻水流量",
            unit="m3/h",
        )
        session.add(retry_point)
        await session.flush()

    state["should_fail"] = True
    with pytest.raises(RuntimeError, match="transient embedding"):
        await worker.run_once()
    assert await worker.run_once() == 0

    failed_status = await point_embedding_state.read_status(
        sessions, fake_ai, vector_client=reader_client
    )
    assert failed_status.failed_points == 1
    assert failed_status.pending_points == 1

    await point_embedding_state.trigger_rebuild(
        sessions,
        fake_ai,
        actor="e2e-admin",
        mode="retry_failed",
        vector_client=writer_client,
    )
    state["should_fail"] = False
    assert await worker.run_once() == 1
    recovered = await point_embedding_state.read_status(
        sessions, fake_ai, vector_client=reader_client
    )
    assert recovered.status == "ready"
    assert recovered.indexed_points == 4


async def _assert_dimension_switch_and_purge(
    sessions: CollectSqliteSessions,
    clients: tuple[AsyncMilvusClient, AsyncMilvusClient],
    fake_ai: AiClient,
    *,
    ids: tuple[uuid.UUID, uuid.UUID, uuid.UUID],
) -> None:
    """验证 4 维切换至 8 维重建、旧维度清理与点位及数据源删除级联清理。

    Args: sessions, clients, fake_ai, ids。
    """
    writer_client, reader_client = clients
    source_chiller_id, supply_point_id, pressure_point_id = ids
    worker = PointIndexWorker(
        database=sessions, ai=fake_ai, vector_client=writer_client
    )
    searcher = PointSearch(
        database=sessions, ai=fake_ai, vector_client=reader_client
    )

    needs_rebuild = await point_embedding_state.read_status(
        sessions, fake_ai, vector_client=reader_client
    )
    assert needs_rebuild.status == "needs_rebuild"
    assert needs_rebuild.is_rebuild_required is True

    degraded = await searcher.search("CHW_OUT", None, 6)
    assert degraded.mode == "keyword"
    assert degraded.items[0].code == "CHW_OUT"

    rebuilt = await point_embedding_state.trigger_rebuild(
        sessions,
        fake_ai,
        actor="e2e-admin",
        mode="full",
        vector_client=writer_client,
    )
    assert rebuilt.rebuild_epoch == 1
    assert rebuilt.pending_points == 4

    assert await worker.run_once() == 4
    after_switch = await point_embedding_state.read_status(
        sessions, fake_ai, vector_client=reader_client
    )
    assert after_switch.status == "ready"
    assert after_switch.indexed_points == 4
    assert await writer_client.count(point_embedding_collection(4)) == 0
    assert await writer_client.count(point_embedding_collection(8)) == 4
    assert await writer_client.count(POINT_META_COLLECTION) == 4

    hybrid_8d = await searcher.search("冷媒出口", None, 6)
    assert hybrid_8d.mode == "hybrid"
    assert [item.code for item in hybrid_8d.items] == ["CHW_OUT"]

    async with sessions.session() as session:
        await point_service.delete_point(
            session,
            point_id=supply_point_id,
            ledger_references=_zero_ledger_refs,
            actor=_ACTOR,
            is_forced=True,
            vector_client=writer_client,
        )
    assert await writer_client.count(point_embedding_collection(8)) == 3
    assert await writer_client.count(POINT_META_COLLECTION) == 3

    async with sessions.session() as session:
        await source_service.delete_source(
            session,
            source_id=source_chiller_id,
            actor=_ACTOR,
            is_forced=True,
            vector_client=writer_client,
        )
    assert await writer_client.count(point_embedding_collection(8)) == 1
    assert await writer_client.count(POINT_META_COLLECTION) == 1

    async with sessions.session() as session:
        await point_service.delete_points(
            session,
            point_ids=[pressure_point_id],
            ledger_references=_zero_ledger_refs,
            actor=_ACTOR,
            is_forced=True,
            vector_client=writer_client,
        )
    assert await writer_client.count(point_embedding_collection(8)) == 0
    assert await writer_client.count(POINT_META_COLLECTION) == 0


async def test_milvus_point_vector_full_lifecycle_e2e(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """端到端验证索引构建、混合检索、冷却重试、4 到 8 维重建切换与删除清理。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        point_semantic, "upsert_do_nothing", sqlite_upsert_do_nothing
    )
    fake_ai = AiClient("http://ai.e2e", SecretStr("k" * 32))
    profile_4d = PointEmbeddingProfile(
        client=fake_ai,
        signature="e2e-sig-4d",
        purpose="platform.embedding",
        provider_name="local",
        model_name="embed-4d",
        dimensions=4,
    )
    profile_8d = PointEmbeddingProfile(
        client=fake_ai,
        signature="e2e-sig-8d",
        purpose="platform.embedding",
        provider_name="local",
        model_name="embed-8d",
        dimensions=8,
    )
    state: dict[str, Any] = {"profile": profile_4d, "should_fail": False}

    async def load_active_profile(_ai: object) -> PointEmbeddingProfile:
        """返回当前测试阶段使用的嵌入配置。Args: _ai。"""
        return state["profile"]

    async def compute_vectors(
        profile: PointEmbeddingProfile, texts: list[str]
    ) -> list[list[float]]:
        """按当前维度生成测试向量并在故障开关开启时抛错。

        Args: profile, texts。
        """
        if state["should_fail"]:
            raise RuntimeError("transient embedding outage")
        if profile.dimensions == 8:
            return [_unit_vector_8d(item) for item in texts]
        return [_unit_vector_4d(item) for item in texts]

    monkeypatch.setattr(point_search, "load_profile", load_active_profile)
    monkeypatch.setattr(point_search, "embed_texts", compute_vectors)
    monkeypatch.setattr(point_index_worker, "load_profile", load_active_profile)
    monkeypatch.setattr(point_index_worker, "embed_texts", compute_vectors)
    monkeypatch.setattr(
        point_embedding_state, "load_profile", load_active_profile
    )

    sessions = await open_collect_sqlite()
    try:
        async with _ephemeral_milvus_clients() as clients:
            writer_client, _reader_client = clients
            source_chiller = make_collect_source(
                code="chiller-1", name="一号冷机 PLC"
            )
            source_air = make_collect_source(
                code="air-1", name="一号空压站 PLC", description="压缩空气"
            )
            async with sessions.session() as session:
                session.add_all([source_chiller, source_air])
                await session.flush()
                supply_point = make_collect_point(
                    source_chiller.id,
                    code="CHW_OUT",
                    name="冷冻水供水温度",
                    description="蒸发器出水温度",
                )
                return_point = make_collect_point(
                    source_chiller.id,
                    code="CHW_IN",
                    name="冷冻水回水温度",
                    description="蒸发器回水温度",
                )
                pressure_point = make_collect_point(
                    source_air.id,
                    code="AIR_MAIN_P",
                    name="压缩空气总管压力",
                    description="空压母管压力",
                    unit="kPa",
                )
                session.add_all([supply_point, return_point, pressure_point])
                await session.flush()

            await _assert_initial_index_and_cooldown_retry(
                sessions,
                clients,
                fake_ai,
                state,
                (source_chiller.id, source_air.id),
            )
            state["profile"] = profile_8d
            await _assert_dimension_switch_and_purge(
                sessions,
                clients,
                fake_ai,
                ids=(source_chiller.id, supply_point.id, pressure_point.id),
            )
            assert await writer_client.count(POINT_META_COLLECTION) == 0
    finally:
        await sessions.dispose()

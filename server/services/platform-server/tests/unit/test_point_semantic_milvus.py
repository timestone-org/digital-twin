"""验证平台点位语义索引在 Milvus 2.5 后端下的集合契约、CRUD 与混合检索。"""

from __future__ import annotations

import ast
import importlib.util
import uuid
from collections.abc import AsyncIterator, Callable
from datetime import timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from pydantic import SecretStr

from lib.db import (
    MILVUS_CAPABILITIES,
    AsyncMilvusClient,
    MilvusCollectionSpec,
    MilvusError,
    MilvusErrorKind,
    datetime_to_us,
)
from lib.utils.timeutils import utcnow
from platform_server import (
    point_semantic_milvus_schema as leaf_milvus_schema,
)
from platform_server.ai_client import AiClient
from platform_server.apps.collect.crud import (
    point_semantic,
    point_semantic_milvus_search,
)
from platform_server.apps.collect.crud import (
    point_semantic_milvus_schema as crud_milvus_schema,
)
from platform_server.apps.collect.crud.point_semantic import PendingPoint
from platform_server.apps.collect.crud.point_semantic_milvus import (
    POINT_META_COLLECTION,
    POINT_META_DUMMY_VECTOR,
    milvus_dominant_signature,
    milvus_index_stats,
    milvus_pending,
    milvus_reset_failed_cooldown,
    milvus_save_many,
    milvus_search,
    point_embedding_collection,
    point_embedding_collection_spec,
    point_meta_collection_spec,
    purge_point_embeddings_milvus,
    validate_point_dimensions,
)
from platform_server.apps.collect.crud.point_semantic_split import (
    build_point_content,
)
from platform_server.apps.collect.errors import PointSearchTimedOut
from platform_server.apps.collect.models import CollectPoint, CollectSource
from platform_server.apps.collect.services import point_search
from platform_server.apps.collect.services.point_embedding import (
    PointEmbeddingProfile,
)
from platform_server.apps.collect.services.point_search import PointSearch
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


def _load_bootstrap_point_specs() -> tuple[
    Callable[[], MilvusCollectionSpec],
    Callable[[int], MilvusCollectionSpec],
]:
    """动态加载部署自举模块中的平台点位 Milvus 集合规格构造器。"""
    bootstrap_path = (
        Path(__file__).resolve().parents[4] / "deploy" / "tier_bootstrap.py"
    )
    spec = importlib.util.spec_from_file_location(
        "tier_bootstrap_point_contract", bootstrap_path
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    namespace = vars(module)
    return (
        cast(
            "Callable[[], MilvusCollectionSpec]",
            namespace["_milvus_point_meta_spec"],
        ),
        cast(
            "Callable[[int], MilvusCollectionSpec]",
            namespace["_milvus_point_embedding_spec"],
        ),
    )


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


def test_point_milvus_schema_matches_tier_bootstrap_contract() -> None:
    """验证平台点位集合规格与部署自举脚本逐字段完全一致并拦截非法维度。"""
    bootstrap_meta, bootstrap_emb = _load_bootstrap_point_specs()

    assert point_meta_collection_spec() == bootstrap_meta()
    assert point_embedding_collection_spec(1024) == bootstrap_emb(1024)
    assert point_embedding_collection_spec(8) == bootstrap_emb(8)
    assert point_embedding_collection(16) == "dt_point_embeddings_16"

    for bad_dim in (0, -4, MILVUS_CAPABILITIES.max_dimensions + 1, True):
        with pytest.raises(ValueError, match="维度"):
            validate_point_dimensions(cast("int", bad_dim))


def test_point_semantic_milvus_schema_leaf_reexports_and_imports() -> None:
    """验证点位 Milvus 规格叶子模块仅依赖 lib.db 且 CRUD 薄层重导出一致。"""
    expected_exports = (
        "POINT_EMBEDDING_PREFIX",
        "POINT_META_COLLECTION",
        "POINT_META_DUMMY_VECTOR",
        "point_embedding_collection",
        "point_embedding_collection_spec",
        "point_meta_collection_spec",
        "validate_point_dimensions",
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


async def test_dominant_signature_and_index_stats_edge_cases(
    collect_db: CollectSqliteSessions,
) -> None:
    """验证主导签名平票规则、孤儿过滤、缺失集合计数与哈希漂移统计口径。

    Args: collect_db。
    """
    client, transport = build_in_memory_milvus_client()
    async with collect_db.session() as session:
        assert await milvus_dominant_signature(session, client) is None
        empty_stats = await milvus_index_stats(
            session, client, target_signature="sig-a", active_signature="sig-a"
        )
        assert empty_stats == (0, 0, 0, 0, None)

    source_a, source_b, points = await _seed_two_sources(collect_db)
    async with collect_db.session() as session:
        assert await milvus_dominant_signature(session, client) is None
        missing_stats = await milvus_index_stats(
            session, client, target_signature="sig-a", active_signature="sig-a"
        )
        assert missing_stats == (3, 0, 0, 0, None)
        no_sig_stats = await milvus_index_stats(
            session, client, target_signature=None, active_signature=None
        )
        assert no_sig_stats == (3, 0, 0, 0, None)

    await client.ensure_collection(point_meta_collection_spec())
    base_time = utcnow()
    hashes = [
        build_point_content(
            point,
            source_a if point.source_id == source_a.id else source_b,
        )[1]
        for point in points
    ]
    await client.upsert(
        POINT_META_COLLECTION,
        [
            {
                "point_id": str(points[0].id),
                "source_id": str(points[0].source_id),
                "content_hash": hashes[0],
                "model_signature": "sig-old",
                "has_embedding": True,
                "dimensions": 4,
                "updated_at_us": datetime_to_us(
                    base_time - timedelta(seconds=30)
                ),
                "dummy_vec": list(POINT_META_DUMMY_VECTOR),
            },
            {
                "point_id": str(points[1].id),
                "source_id": str(points[1].source_id),
                "content_hash": hashes[1],
                "model_signature": "sig-new",
                "has_embedding": True,
                "dimensions": 4,
                "updated_at_us": datetime_to_us(base_time),
                "dummy_vec": list(POINT_META_DUMMY_VECTOR),
            },
            {
                "point_id": str(points[2].id),
                "source_id": str(points[2].source_id),
                "content_hash": hashes[2],
                "model_signature": "sig-new",
                "has_embedding": False,
                "dimensions": 0,
                "updated_at_us": datetime_to_us(base_time),
                "dummy_vec": list(POINT_META_DUMMY_VECTOR),
            },
            {
                "point_id": str(uuid.uuid4()),
                "source_id": str(source_a.id),
                "content_hash": "orphan",
                "model_signature": "sig-old",
                "has_embedding": True,
                "dimensions": 4,
                "updated_at_us": datetime_to_us(
                    base_time + timedelta(seconds=60)
                ),
                "dummy_vec": list(POINT_META_DUMMY_VECTOR),
            },
        ],
    )

    async with collect_db.session() as session:
        assert await milvus_dominant_signature(session, client) == "sig-new"
        stats = await point_semantic.index_stats(
            session,
            target_signature="sig-new",
            active_signature="sig-old",
            vector_client=client,
        )
        assert stats.total_points == 3
        assert stats.indexed_points == 1
        assert stats.failed_points == 1
        assert stats.pending_points == 2
        assert stats.active_indexed_points == 1
        assert stats.last_indexed_at == base_time

        points[1].name = "冷冻水回水温度修订版"
        session.add(points[1])
        await session.flush()
        drifted = await point_semantic.index_stats(
            session,
            target_signature="sig-new",
            active_signature="sig-old",
            vector_client=client,
        )
        assert drifted.indexed_points == 0
        assert drifted.failed_points == 1
        assert drifted.last_indexed_at == base_time
    assert transport.requests


async def test_save_many_cas_guards_ordering_and_dimension_switch(
    collect_db: CollectSqliteSessions,
) -> None:
    """验证批写 CAS 覆盖守卫、向量先于元数据写序、维度切换与旧维度清理。

    Args: collect_db。
    """
    client, transport = build_in_memory_milvus_client()
    source_a, _source_b, points = await _seed_two_sources(collect_db)
    first_point = points[0]
    first_hash = build_point_content(first_point, source_a)[1]

    async with collect_db.session() as session:
        await milvus_save_many(session, client, [], "sig-v1", [])
        await milvus_save_many(
            session,
            client,
            [(first_point.id, "stale-hash", None)],
            "sig-v1",
            [[1.0, 0.0, 0.0, 0.0]],
        )
        assert transport.collection_rows(POINT_META_COLLECTION) == {}

        transport.requests.clear()
        await milvus_save_many(
            session,
            client,
            [(first_point.id, first_hash, None)],
            "sig-v1",
            [[1.0, 0.0, 0.0, 0.0]],
        )
        upsert_order = [
            str(entry.payload.get("collectionName"))
            for entry in transport.requests
            if entry.endpoint == "/v2/vectordb/entities/upsert"
        ]
        assert upsert_order == [
            "dt_point_embeddings_4",
            POINT_META_COLLECTION,
        ]

        await milvus_save_many(
            session,
            client,
            [(first_point.id, first_hash, "sig-v1")],
            "sig-v1",
            [None],
        )
        meta_after_null = transport.collection_rows(POINT_META_COLLECTION)[
            str(first_point.id)
        ]
        assert meta_after_null["has_embedding"] is True
        assert meta_after_null["dimensions"] == 4

        await milvus_save_many(
            session,
            client,
            [(first_point.id, first_hash, "sig-older")],
            "sig-older",
            [[0.0, 1.0, 0.0, 0.0]],
        )
        vec_after_stale = transport.collection_rows("dt_point_embeddings_4")[
            str(first_point.id)
        ]
        assert vec_after_stale["model_signature"] == "sig-v1"

        transport.requests.clear()
        await milvus_save_many(
            session,
            client,
            [(first_point.id, first_hash, "sig-v1")],
            "sig-v2",
            [[0.5] * 8],
        )
        mutation_ops = [
            (entry.endpoint, str(entry.payload.get("collectionName")))
            for entry in transport.requests
            if entry.endpoint
            in ("/v2/vectordb/entities/upsert", "/v2/vectordb/entities/delete")
        ]
        assert mutation_ops == [
            ("/v2/vectordb/entities/upsert", "dt_point_embeddings_8"),
            ("/v2/vectordb/entities/upsert", POINT_META_COLLECTION),
            ("/v2/vectordb/entities/delete", "dt_point_embeddings_4"),
        ]
        assert str(first_point.id) not in transport.collection_rows(
            "dt_point_embeddings_4"
        )
        assert str(first_point.id) in transport.collection_rows(
            "dt_point_embeddings_8"
        )

        first_point.description = "内容变更后嵌入失败"
        session.add(first_point)
        await session.flush()
        changed_hash = build_point_content(first_point, source_a)[1]
        await milvus_save_many(
            session,
            client,
            [(first_point.id, changed_hash, "sig-v2")],
            "sig-v2",
            [None],
        )
        assert str(first_point.id) not in transport.collection_rows(
            "dt_point_embeddings_8"
        )
        meta_failed = transport.collection_rows(POINT_META_COLLECTION)[
            str(first_point.id)
        ]
        assert meta_failed["has_embedding"] is False
        assert meta_failed["dimensions"] == 0


async def test_pending_priority_cooldown_and_reset_failed(
    collect_db: CollectSqliteSessions,
) -> None:
    """验证未建索引优先、60 秒失败冷却抑制以及重置冷却后立即重试。

    Args: collect_db。
    """
    client, transport = build_in_memory_milvus_client()
    _source_a, _source_b, points = await _seed_two_sources(collect_db)

    assert await milvus_reset_failed_cooldown(client, "sig-v1") == 0

    async with collect_db.session() as session:
        assert await milvus_pending(session, client, "sig-v1", 0) == []
        first_batch = await milvus_pending(session, client, "sig-v1", 2)
        assert len(first_batch) == 2

        await point_semantic.save_many(
            session,
            [
                PendingPoint(point_id, content_hash, content, prev_sig)
                for point_id, content_hash, content, prev_sig in first_batch
            ],
            "sig-v1",
            [None, [1.0, 0.0, 0.0, 0.0]],
            vector_client=client,
        )

        next_batch = await milvus_pending(session, client, "sig-v1", 10)
        assert [entry[0] for entry in next_batch] == [
            point.id
            for point in points
            if point.id not in {item[0] for item in first_batch}
        ]

        await point_semantic.save_many(
            session,
            [
                PendingPoint(point_id, content_hash, content, prev_sig)
                for point_id, content_hash, content, prev_sig in next_batch
            ],
            "sig-v1",
            [[0.0, 1.0, 0.0, 0.0]],
            vector_client=client,
        )

        assert await milvus_pending(session, client, "sig-v1", 10) == []

        reset_count = await point_semantic.reset_failed_cooldown(
            session, "sig-v1", vector_client=client
        )
        assert reset_count == 1
        meta_row = transport.collection_rows(POINT_META_COLLECTION)[
            str(first_batch[0][0])
        ]
        assert meta_row["dummy_vec"] == list(POINT_META_DUMMY_VECTOR)
        assert meta_row["has_embedding"] is False

        retry_batch = await milvus_pending(session, client, "sig-v1", 10)
        assert [entry[0] for entry in retry_batch] == [first_batch[0][0]]
        assert retry_batch[0][3] == "sig-v1"
        assert await milvus_reset_failed_cooldown(client, "other-sig") == 0


async def test_hybrid_search_filters_rrf_cutoff_and_error_handling(
    collect_db: CollectSqliteSessions,
) -> None:
    """验证混合检索相似度阈值、数据源过滤、缺失集合、空探测与超时及鉴权异常。

    Args: collect_db。
    """
    fault_mode = "ok"

    def fault_hook(
        recorded: RecordedMilvusRequest,
    ) -> tuple[int, bytes] | BaseException | None:
        """按开关在向量检索端点注入超时或鉴权失败响应。Args: recorded。"""
        if fault_mode == "timeout" and recorded.endpoint.endswith(
            "/entities/search"
        ):
            return json_response(
                code=1800, message="search timeout", status_code=504
            )
        if fault_mode == "auth":
            return json_response(
                code=1801, message="unauthenticated", status_code=401
            )
        return None

    client, transport = build_in_memory_milvus_client(on_request=fault_hook)
    source_a, source_b, points = await _seed_two_sources(collect_db)

    async with collect_db.session() as session:
        lexical_only, pending_zero = await point_semantic.search(
            session,
            {
                "query": "CHW_SUPPLY",
                "source_id": None,
                "limit": 10,
                "signature": None,
                "probe": None,
            },
            vector_client=client,
        )
        assert [row["code"] for row in lexical_only] == ["CHW_SUPPLY"]
        assert pending_zero == 0
        assert transport.requests == []

        missing_found, missing_pending = await point_semantic.search(
            session,
            {
                "query": "CHW_SUPPLY",
                "source_id": None,
                "limit": 10,
                "signature": "sig-v1",
                "probe": [1.0, 0.0, 0.0, 0.0],
            },
            vector_client=client,
        )
        assert [row["code"] for row in missing_found] == ["CHW_SUPPLY"]
        assert missing_pending == 3

        no_probe_found, no_probe_pending = await point_semantic.search(
            session,
            {
                "query": "CHW_SUPPLY",
                "source_id": None,
                "limit": 10,
                "signature": "sig-v1",
                "probe": None,
            },
            vector_client=client,
        )
        assert [row["code"] for row in no_probe_found] == ["CHW_SUPPLY"]
        assert no_probe_pending == 3

        batch = await point_semantic.pending(
            session, "sig-v1", vector_client=client
        )
        vectors_by_code = {
            "CHW_SUPPLY": [1.0, 0.0, 0.0, 0.0],
            "CHW_RETURN": [0.4, 0.9, 0.0, 0.0],
            "AIR_PRESS": [0.95, 0.0, 0.0, 0.0],
        }
        code_by_id = {point.id: point.code for point in points}
        await point_semantic.save_many(
            session,
            batch,
            "sig-v1",
            [vectors_by_code[code_by_id[item.point_id]] for item in batch],
            vector_client=client,
        )

        transport.requests.clear()
        found, pending_count = await point_semantic.search(
            session,
            {
                "query": "冷水出口",
                "source_id": None,
                "limit": 10,
                "signature": "sig-v1",
                "probe": [1.0, 0.0, 0.0, 0.0],
            },
            vector_client=client,
        )
        assert pending_count == 0
        assert [row["code"] for row in found] == ["CHW_SUPPLY", "AIR_PRESS"]
        search_requests = [
            entry
            for entry in transport.requests
            if entry.endpoint == "/v2/vectordb/entities/search"
        ]
        assert len(search_requests) == 1
        search_params = cast(
            "dict[str, Any]", search_requests[0].payload["searchParams"]
        )
        assert search_params["metricType"] == "IP"
        assert point_semantic_milvus_search._HNSW_EF_FLOOR == 256
        assert search_params["params"]["ef"] >= 256
        assert search_params["params"]["ef"] == 320

        scoped, scoped_pending = await point_semantic.search(
            session,
            {
                "query": "冷水出口",
                "source_id": source_a.id,
                "limit": 10,
                "signature": "sig-v1",
                "probe": [1.0, 0.0, 0.0, 0.0],
            },
            vector_client=client,
        )
        assert scoped_pending == 0
        assert [row["code"] for row in scoped] == ["CHW_SUPPLY"]

        points[2].name = "压缩空气总管压力修订"
        session.add(points[2])
        await session.flush()
        fresh_hits, _ = await milvus_search(
            session,
            client,
            query_lower="冷水出口",
            compact_query="冷水出口",
            tokens=["冷水出口"],
            parameters={
                "query": "冷水出口",
                "source_id": None,
                "limit": 10,
                "signature": "sig-v1",
                "probe": [1.0, 0.0, 0.0, 0.0],
            },
        )
        assert [row["code"] for row in fresh_hits] == ["CHW_SUPPLY"]

        empty_rows, empty_pending = await point_semantic.search(
            session,
            {
                "query": "CHW_SUPPLY",
                "source_id": uuid.uuid4(),
                "limit": 10,
                "signature": "sig-v1",
                "probe": [1.0, 0.0, 0.0, 0.0],
            },
            vector_client=client,
        )
        assert empty_rows == []
        assert empty_pending == 0

        fault_mode = "timeout"
        with pytest.raises(PointSearchTimedOut, match="超时"):
            await point_semantic.search(
                session,
                {
                    "query": "CHW_SUPPLY",
                    "source_id": source_b.id,
                    "limit": 10,
                    "signature": "sig-v1",
                    "probe": [1.0, 0.0, 0.0, 0.0],
                },
                vector_client=client,
            )

        fault_mode = "auth"
        with pytest.raises(MilvusError) as caught:
            await point_semantic.search(
                session,
                {
                    "query": "CHW_SUPPLY",
                    "source_id": None,
                    "limit": 5,
                    "signature": "sig-v1",
                    "probe": [1.0, 0.0, 0.0, 0.0],
                },
                vector_client=client,
            )
        assert caught.value.kind is MilvusErrorKind.AUTH

        with pytest.raises(MilvusError) as purge_caught:
            await purge_point_embeddings_milvus(client, [points[0].id])
        assert purge_caught.value.kind is MilvusErrorKind.AUTH


async def test_fresh_client_point_search_resolves_primary_key_lazily(
    collect_db: CollectSqliteSessions,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未调用建表接口的全新读客户端可执行点位混合搜索并惰性解析主键。

    Args: collect_db, monkeypatch。
    """
    writer_client, transport = build_in_memory_milvus_client()
    _source_a, _source_b, points = await _seed_two_sources(collect_db)

    async with collect_db.session() as session:
        batch = await point_semantic.pending(
            session, "sig-fresh", vector_client=writer_client
        )
        code_by_id = {point.id: point.code for point in points}
        vectors_by_code = {
            "CHW_SUPPLY": [1.0, 0.0, 0.0, 0.0],
            "CHW_RETURN": [0.0, 1.0, 0.0, 0.0],
            "AIR_PRESS": [0.0, 0.0, 1.0, 0.0],
        }
        await point_semantic.save_many(
            session,
            batch,
            "sig-fresh",
            [vectors_by_code[code_by_id[item.point_id]] for item in batch],
            vector_client=writer_client,
        )

    fake_ai = AiClient("http://ai.test", SecretStr("k" * 32))
    profile = PointEmbeddingProfile(
        client=fake_ai,
        signature="sig-fresh",
        purpose="platform.embedding",
        provider_name="local",
        model_name="embed-4d",
        dimensions=4,
    )

    async def fake_profile(_ai: object) -> PointEmbeddingProfile:
        """返回与索引签名一致的测试配置。Args: _ai。"""
        return profile

    async def fake_embed(
        _profile: PointEmbeddingProfile, texts: list[str]
    ) -> list[list[float]]:
        """返回命中供水温度向量的查询向量。Args: _profile, texts。"""
        return [[1.0, 0.0, 0.0, 0.0] for _ in texts]

    monkeypatch.setattr(point_search, "load_profile", fake_profile)
    monkeypatch.setattr(point_search, "embed_texts", fake_embed)

    fresh_client = AsyncMilvusClient(
        dsn="milvus+http://127.0.0.1:19530/digitaltwin",
        search_consistency_level="Bounded",
        transport=transport,
    )
    transport.requests.clear()
    result = await PointSearch(
        database=collect_db, ai=fake_ai, vector_client=fresh_client
    ).search("冷媒出口", None, 6)

    assert result.mode == "hybrid"
    assert [item.code for item in result.items] == ["CHW_SUPPLY"]
    assert result.pending_count == 0
    assert any(
        entry.endpoint == "/v2/vectordb/collections/describe"
        for entry in transport.requests
    )

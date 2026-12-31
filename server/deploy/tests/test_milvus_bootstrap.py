"""验证 Milvus 独立向量层幂等自举、Schema 规格、迁移失败关闭及实连烟测契约。"""

from __future__ import annotations

import asyncio
import json
import os
import socket
from collections.abc import Mapping
from dataclasses import dataclass
from unittest.mock import AsyncMock

import pytest
from pydantic import SecretStr, ValidationError

from deploy import migrate, tier_bootstrap
from lib.db import (
    AsyncMilvusClient,
    MilvusAdapter,
    MilvusCollectionSpec,
    MilvusError,
    MilvusErrorKind,
    MilvusFieldSpec,
    MilvusIndexSpec,
    MilvusSearchOptions,
    PoolProfile,
    VectorEndpoint,
)

_LIVE_HOST = os.getenv("MILVUS_TEST_HOST", "127.0.0.1")  # 实测容器地址
_LIVE_PORT = int(os.getenv("MILVUS_TEST_PORT", "19530"))  # 实测容器端口
_LIVE_USER = os.getenv("MILVUS_TEST_USER", "")  # 实测容器账号
_LIVE_PASSWORD = os.getenv("MILVUS_TEST_PASSWORD", "")  # 实测容器口令
_SMOKE_DATABASE = "dt_milvus_bootstrap_smoke"  # 隔离烟测数据库名


def _is_local_milvus_reachable(host: str, port: int) -> bool:
    """探测本机或指定 Milvus REST 端口是否可达。Args: host, port。"""
    try:
        with socket.create_connection((host, port), timeout=0.3):
            return True
    except OSError:
        return False


def _offline_json(
    *, code: int = 0, data: object = None, message: str = ""
) -> tuple[int, bytes]:
    """构造离线假传输层返回的 Milvus JSON 响应元组。

    Args: code, data, message。
    """
    envelope: dict[str, object] = {"code": code}
    if data is not None:
        envelope["data"] = data
    if message:
        envelope["message"] = message
    return 200, json.dumps(envelope).encode("utf-8")


class _OfflineMilvusTransport:
    """为离线 CI 提供覆盖建库、建集合、索引、加载与读写的状态化假传输层。"""

    def __init__(self) -> None:
        """初始化离线内存数据库与集合状态表。"""
        self.databases: dict[str, dict[str, dict[str, object]]] = {
            "default": {}
        }
        self.endpoints_called: list[str] = []

    def _handle_collection_endpoint(
        self,
        endpoint: str,
        collections: dict[str, dict[str, object]],
        payload: Mapping[str, object],
    ) -> tuple[int, bytes]:
        """处理集合管理相关的离线 REST 请求。

        Args: endpoint, collections, payload。
        """
        name = str(payload.get("collectionName") or "")
        if endpoint == "/v2/vectordb/collections/has":
            return _offline_json(data={"has": name in collections})
        if endpoint == "/v2/vectordb/collections/create":
            collections.setdefault(
                name,
                {"schema": payload["schema"], "indexes": [], "loaded": False},
            )
            return _offline_json(data={})
        if endpoint == "/v2/vectordb/indexes/create":
            collections[name]["indexes"] = list(
                payload["indexParams"]  # type: ignore[arg-type]  # 测试离线状态表
            )
            return _offline_json(data={})
        if endpoint == "/v2/vectordb/collections/get_load_state":
            is_loaded = bool(collections.get(name, {}).get("loaded"))
            state = "LoadStateLoaded" if is_loaded else "LoadStateNotLoad"
            return _offline_json(data={"loadState": state})
        if endpoint == "/v2/vectordb/collections/load":
            collections[name]["loaded"] = True
        return _offline_json(data={})

    async def post(
        self,
        url: str,
        *,
        payload: Mapping[str, object],
        headers: Mapping[str, str],
        timeout_s: float,
    ) -> tuple[int, bytes]:
        """按 Milvus REST v2 路径更新离线状态并返回标准响应。

        Args: url, payload, headers, timeout_s。
        """
        del headers, timeout_s
        endpoint = "/" + url.split("://", 1)[-1].split("/", 1)[-1]
        self.endpoints_called.append(endpoint)
        db_name = str(payload.get("dbName") or "default")
        if endpoint == "/v2/vectordb/databases/list":
            return _offline_json(data=sorted(self.databases))
        if endpoint == "/v2/vectordb/databases/create":
            self.databases.setdefault(db_name, {})
            return _offline_json(data={})
        collections = self.databases.setdefault(db_name, {})
        if endpoint == "/v2/vectordb/collections/list":
            return _offline_json(data=sorted(collections))
        return self._handle_collection_endpoint(endpoint, collections, payload)

    async def aclose(self) -> None:
        """空释放操作。"""
        return


def test_milvus_bootstrap_collection_specs_match_frozen_schema() -> None:
    """验证自举模块内五类 Milvus 集合字段、维度与索引完全符合冻结规格。"""
    meta = tier_bootstrap._milvus_point_meta_spec()
    assert meta == MilvusCollectionSpec(
        name="dt_point_embedding_meta",
        fields=(
            MilvusFieldSpec(
                "point_id", "VarChar", is_primary=True, max_length=36
            ),
            MilvusFieldSpec("source_id", "VarChar", max_length=36),
            MilvusFieldSpec("content_hash", "VarChar", max_length=64),
            MilvusFieldSpec("model_signature", "VarChar", max_length=128),
            MilvusFieldSpec("has_embedding", "Bool"),
            MilvusFieldSpec("dimensions", "Int64"),
            MilvusFieldSpec("updated_at_us", "Int64"),
            MilvusFieldSpec("dummy_vec", "FloatVector", dim=2),
        ),
        indexes=(
            MilvusIndexSpec("dummy_vec", "idx_point_meta_vec", "FLAT", "IP"),
            MilvusIndexSpec(
                "model_signature", "idx_point_meta_sig", "INVERTED"
            ),
            MilvusIndexSpec("source_id", "idx_point_meta_source", "INVERTED"),
            MilvusIndexSpec(
                "has_embedding", "idx_point_meta_has_emb", "INVERTED"
            ),
        ),
    )

    point_emb = tier_bootstrap._milvus_point_embedding_spec(1024)
    assert point_emb.name == "dt_point_embeddings_1024"
    assert point_emb.primary_key_field == "point_id"
    assert point_emb.indexes[0] == MilvusIndexSpec(
        "embedding",
        "idx_point_emb_hnsw",
        "HNSW",
        "IP",
        (("M", 16), ("efConstruction", 200)),
    )

    chunk_spec, gen_spec, ingest_spec = tier_bootstrap._milvus_kb_specs(768)
    assert chunk_spec.name == "dt_kb_chunk_embeddings_768"
    assert chunk_spec.primary_key_field == "chunk_id"
    assert chunk_spec.indexes[0].metric_type == "COSINE"
    assert gen_spec.name == "dt_kb_generation_embeddings_768"
    assert gen_spec.primary_key_field == "entry_id"
    assert gen_spec.fields[0].max_length == 73
    assert ingest_spec.name == "dt_kb_ingest_vectors_768"
    assert ingest_spec.fields[0].max_length == 96
    assert ingest_spec.indexes[0] == MilvusIndexSpec(
        "embedding", "idx_kb_ingest_flat", "FLAT", "COSINE"
    )

    for bad_dim in (0, -1, 32769):
        with pytest.raises(ValueError, match="维度超出范围"):
            tier_bootstrap._milvus_point_embedding_spec(bad_dim)
        with pytest.raises(ValueError, match="维度超出范围"):
            tier_bootstrap._milvus_kb_specs(bad_dim)

    for flag_dimension in (True, False):
        with pytest.raises(ValueError, match="正整数"):
            tier_bootstrap._milvus_point_embedding_spec(flag_dimension)
        with pytest.raises(ValueError, match="布尔值"):
            tier_bootstrap._milvus_kb_specs(flag_dimension)


@pytest.mark.asyncio
async def test_bootstrap_vector_tier_rejects_unsupported_non_sqlalchemy_engine(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未知非 SQLAlchemy 向量引擎在自举阶段显式报错而非静默跳过。

    Args: monkeypatch。
    """

    @dataclass(frozen=True)
    class _UnsupportedVectorAdapter:
        """模拟未接入自举分支的非 SQLAlchemy 向量引擎适配器。"""

        name: str = "qdrant"
        has_sqlalchemy_engine: bool = False

    monkeypatch.setattr(
        tier_bootstrap,
        "get_vector_adapter",
        lambda _engine_name: _UnsupportedVectorAdapter(),
    )
    endpoint = VectorEndpoint("vec.internal", 6333, "root", "pw", "vec_db")
    with pytest.raises(ValueError, match="不支持的非 SQLAlchemy 引擎：qdrant"):
        await tier_bootstrap.bootstrap_vector_tier("qdrant", endpoint)


@pytest.mark.asyncio
async def test_wait_ping_ready_skips_sleep_when_deadline_elapsed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证探测耗时超过截止预算时不额外休眠并立即抛出超时异常。

    Args: monkeypatch。
    """
    real_sleep = asyncio.sleep
    sleep_mock = AsyncMock()

    class _SlowPingClient:
        """模拟单次探测耗时超过截止时间的不可达客户端。"""

        async def ping(self) -> bool:
            """延迟超过超时预算后返回未就绪。"""
            await real_sleep(0.06)
            return False

    monkeypatch.setattr(tier_bootstrap.asyncio, "sleep", sleep_mock)
    with pytest.raises(
        RuntimeError, match="独立向量库未就绪，初始化等待已超时"
    ):
        await tier_bootstrap._wait_ping_ready(
            _SlowPingClient(), timeout_s=0.05, label="独立向量库"
        )
    sleep_mock.assert_not_awaited()


@pytest.mark.asyncio
async def test_bootstrap_vector_tier_dispatches_to_milvus(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 bootstrap_vector_tier 对 milvus 引擎正确分派至自举函数。

    Args: monkeypatch。
    """
    captured: dict[str, object] = {}

    async def fake_bootstrap(
        endpoint: VectorEndpoint,
        *,
        embedding_dimensions: int = 1024,
        include_knowledge: bool = True,
        wait_timeout_s: float = 30.0,
    ) -> None:
        """记录分派参数。

        Args: endpoint, embedding_dimensions, include_knowledge,
            wait_timeout_s。
        """
        captured["endpoint"] = endpoint
        captured["embedding_dimensions"] = embedding_dimensions
        captured["include_knowledge"] = include_knowledge
        captured["wait_timeout_s"] = wait_timeout_s

    monkeypatch.setattr(tier_bootstrap, "bootstrap_milvus_tier", fake_bootstrap)
    endpoint = VectorEndpoint("milvus.internal", 19530, "root", "pw", "vec_db")
    await tier_bootstrap.bootstrap_vector_tier(
        "milvus",
        endpoint,
        embedding_dimensions=1536,
        include_knowledge=False,
        wait_timeout_s=15.0,
    )
    assert captured == {
        "endpoint": endpoint,
        "embedding_dimensions": 1536,
        "include_knowledge": False,
        "wait_timeout_s": 15.0,
    }


@pytest.mark.asyncio
async def test_bootstrap_milvus_tier_waits_creates_collections_and_skips_kb(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证就绪等待重试、建库、建集合与 include_knowledge=False 跳过知识库集合。

    Args: monkeypatch。
    """
    created_dsns: list[str] = []
    ensured_dbs: list[str] = []
    ensured_cols: list[str] = []
    disposed_count = 0

    class _FakeMilvusClient:
        """模拟 Milvus 客户端追踪就绪探测、建库、建集合与资源释放。"""

        def __init__(self, *, dsn: str, profile: PoolProfile) -> None:
            """记录客户端连接串并模拟首次未就绪。Args: dsn, profile。"""
            del profile
            created_dsns.append(dsn)
            self._ping_calls = 0

        async def ping(self) -> bool:
            """首次返回未就绪，第二次返回就绪。"""
            self._ping_calls += 1
            return self._ping_calls >= 2

        async def ensure_database(self, db_name: str) -> None:
            """记录建库调用。Args: db_name。"""
            ensured_dbs.append(db_name)

        async def ensure_collection(self, spec: MilvusCollectionSpec) -> bool:
            """记录建集合名称。Args: spec。"""
            ensured_cols.append(spec.name)
            return True

        async def dispose(self) -> None:
            """记录释放次数。"""
            nonlocal disposed_count
            disposed_count += 1

    monkeypatch.setattr(tier_bootstrap, "AsyncMilvusClient", _FakeMilvusClient)
    monkeypatch.setattr(tier_bootstrap.asyncio, "sleep", AsyncMock())

    endpoint = VectorEndpoint("milvus.internal", 19530, "root", "pw", "vec_db")
    await tier_bootstrap.bootstrap_milvus_tier(
        endpoint, embedding_dimensions=1024, include_knowledge=True
    )
    assert created_dsns == [
        "milvus+http://root:pw@milvus.internal:19530",
        "milvus+http://root:pw@milvus.internal:19530/vec_db",
    ]
    assert ensured_dbs == ["vec_db"]
    assert ensured_cols == [
        "dt_point_embedding_meta",
        "dt_point_embeddings_1024",
        "dt_kb_chunk_embeddings_1024",
        "dt_kb_generation_embeddings_1024",
        "dt_kb_ingest_vectors_1024",
    ]
    assert disposed_count == 2

    ensured_cols.clear()
    await tier_bootstrap.bootstrap_milvus_tier(
        endpoint, embedding_dimensions=512, include_knowledge=False
    )
    assert ensured_cols == [
        "dt_point_embedding_meta",
        "dt_point_embeddings_512",
    ]


@pytest.mark.asyncio
async def test_bootstrap_milvus_tier_timeout_disposes_root_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 Milvus 等待超时抛出运行期异常且仍释放根客户端。

    Args: monkeypatch。
    """
    dispose = AsyncMock()

    class _UnreachableClient:
        """模拟持续不可达的 Milvus 客户端。"""

        def __init__(self, *, dsn: str, profile: PoolProfile) -> None:
            """绑定释放桩方法。Args: dsn, profile。"""
            del dsn, profile
            self.dispose = dispose

        async def ping(self) -> bool:
            """始终返回不可达。"""
            return False

    monkeypatch.setattr(tier_bootstrap, "AsyncMilvusClient", _UnreachableClient)
    endpoint = VectorEndpoint("127.0.0.1", 19530, "root", "pw", "vec_db")
    with pytest.raises(RuntimeError, match="独立向量库未就绪"):
        await tier_bootstrap.bootstrap_milvus_tier(
            endpoint, wait_timeout_s=0.05
        )
    dispose.assert_awaited_once()


def test_migrate_fail_closed_for_non_default_engines_and_main_error_handling(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非默认时序/向量引擎缺独立连接参数被拒绝及 main 捕获依赖与运行期异常。

    Args: monkeypatch。
    """
    base_values: dict[str, object] = {
        "postgres_host": "pg.test",
        "postgres_user": "owner",
        "postgres_password": SecretStr("pw"),
        "postgres_db": "dt_test",
    }
    with pytest.raises(ValidationError, match="VECTOR_"):
        migrate.RunnerSettings.model_validate(
            {**base_values, "vector_engine": "milvus"}
        )
    with pytest.raises(ValidationError, match="TIMESERIES_"):
        migrate.RunnerSettings.model_validate(
            {**base_values, "timeseries_engine": "tdengine"}
        )

    valid_milvus = migrate.RunnerSettings.model_validate(
        {
            **base_values,
            "vector_engine": "milvus",
            "vector_host": "milvus.test",
            "vector_user": "root",
            "vector_password": SecretStr("pw"),
            "vector_db": "vec_db",
        }
    )
    endpoint = valid_milvus.vector_endpoint()
    assert endpoint is not None
    assert endpoint.port == 19530

    for env_key, env_value in (
        ("POSTGRES_HOST", "pg.test"),
        ("POSTGRES_USER", "owner"),
        ("POSTGRES_PASSWORD", "pw"),
        ("POSTGRES_DB", "dt_test"),
    ):
        monkeypatch.setenv(env_key, env_value)
    monkeypatch.setattr(migrate.sys, "argv", ["migrate.py"])

    for injected in (
        MilvusError("unavailable", kind=MilvusErrorKind.CONNECTION),
        RuntimeError("独立向量库未就绪，初始化等待已超时"),
    ):
        monkeypatch.setattr(migrate, "execute", AsyncMock(side_effect=injected))
        with pytest.raises(SystemExit, match="1"):
            migrate.main()


@pytest.mark.asyncio
async def test_bootstrap_milvus_idempotent_live_or_offline_smoke(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 Milvus 双次幂等自举与基础读写闭环（本机实连优先，否则离线假件）。

    Args: monkeypatch。
    """
    is_live = _is_local_milvus_reachable(_LIVE_HOST, _LIVE_PORT)
    if os.getenv("MILVUS_REQUIRE_LIVE") == "1":
        assert is_live is True

    endpoint = VectorEndpoint(
        host=_LIVE_HOST,
        port=_LIVE_PORT,
        user=_LIVE_USER,
        password=_LIVE_PASSWORD,
        database=_SMOKE_DATABASE,
    )
    if not is_live:
        shared_transport = _OfflineMilvusTransport()

        def build_offline_client(
            *, dsn: str, profile: PoolProfile
        ) -> AsyncMilvusClient:
            """构造共享离线状态传输层的真实 AsyncMilvusClient。

            Args: dsn, profile。
            """
            return AsyncMilvusClient(
                dsn=dsn, profile=profile, transport=shared_transport
            )

        monkeypatch.setattr(
            tier_bootstrap, "AsyncMilvusClient", build_offline_client
        )
        await tier_bootstrap.bootstrap_milvus_tier(
            endpoint, embedding_dimensions=4, wait_timeout_s=1.0
        )
        await tier_bootstrap.bootstrap_milvus_tier(
            endpoint, embedding_dimensions=4, wait_timeout_s=1.0
        )
        assert sorted(shared_transport.databases[_SMOKE_DATABASE]) == [
            "dt_kb_chunk_embeddings_4",
            "dt_kb_generation_embeddings_4",
            "dt_kb_ingest_vectors_4",
            "dt_point_embedding_meta",
            "dt_point_embeddings_4",
        ]
        return

    db_client = AsyncMilvusClient(
        dsn=MilvusAdapter().build_async_url(endpoint),
        profile=PoolProfile(pool_size=2, statement_timeout_ms=15000),
    )
    created_names = (
        "dt_point_embedding_meta",
        "dt_point_embeddings_4",
        "dt_kb_chunk_embeddings_4",
        "dt_kb_generation_embeddings_4",
        "dt_kb_ingest_vectors_4",
    )
    try:
        await tier_bootstrap.bootstrap_milvus_tier(
            endpoint, embedding_dimensions=4, wait_timeout_s=15.0
        )
        await tier_bootstrap.bootstrap_milvus_tier(
            endpoint, embedding_dimensions=4, wait_timeout_s=15.0
        )
        collections = set(await db_client.list_collections())
        assert set(created_names).issubset(collections)

        await db_client.upsert(
            "dt_point_embeddings_4",
            [
                {
                    "point_id": "11111111-1111-7111-8111-111111111111",
                    "source_id": "22222222-2222-7222-8222-222222222222",
                    "model_signature": "smoke-sig",
                    "content_hash": "hash-1",
                    "embedding": [1.0, 0.0, 0.0, 0.0],
                }
            ],
        )
        hits = await db_client.search(
            "dt_point_embeddings_4",
            vector=[1.0, 0.0, 0.0, 0.0],
            anns_field="embedding",
            limit=1,
            options=MilvusSearchOptions(
                metric_type="IP",
                output_fields=("point_id", "content_hash"),
                consistency_level="Strong",
            ),
        )
        assert len(hits) == 1
        assert hits[0].id == "11111111-1111-7111-8111-111111111111"
    finally:
        for collection_name in created_names:
            await db_client.drop_collection(collection_name)
        await db_client.dispose()

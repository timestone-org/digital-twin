"""验证 Milvus 异步客户端、重试、批处理、集合缓存与惰性 httpx 传输层契约。"""

from __future__ import annotations

import asyncio
import importlib
from collections.abc import Mapping
from types import ModuleType

import pytest

from lib.db import (
    AsyncMilvusClient,
    MilvusCollectionSpec,
    MilvusError,
    MilvusErrorKind,
    MilvusFieldSpec,
    MilvusIndexSpec,
    MilvusSearchOptions,
    PoolProfile,
)
from lib.db.vector import milvus_client, milvus_transport
from unit.milvus_fakes import (
    InMemoryMilvusTransport,
    QueuedMilvusTransport,
    json_response,
)


def _sample_spec(
    name: str = "vec_items",
    *,
    is_dynamic_field_enabled: bool = False,
    has_nullable_field: bool = False,
    has_indexes: bool = True,
) -> MilvusCollectionSpec:
    """构造覆盖主键、标量与浮点向量字段的测试集合规格。

    Args: name, is_dynamic_field_enabled, has_nullable_field, has_indexes。
    """
    fields: list[MilvusFieldSpec] = [
        MilvusFieldSpec("item_id", "VarChar", is_primary=True, max_length=36),
        MilvusFieldSpec(
            "tag", "VarChar", max_length=64, is_nullable=has_nullable_field
        ),
        MilvusFieldSpec("is_active", "Bool"),
        MilvusFieldSpec("embedding", "FloatVector", dim=3),
    ]
    indexes: tuple[MilvusIndexSpec, ...] = (
        (
            MilvusIndexSpec(
                "embedding",
                "idx_emb",
                "HNSW",
                "COSINE",
                (("M", 16), ("efConstruction", 200)),
            ),
            MilvusIndexSpec("tag", "idx_tag", "INVERTED"),
        )
        if has_indexes
        else ()
    )
    return MilvusCollectionSpec(
        name=name,
        fields=tuple(fields),
        indexes=indexes,
        is_dynamic_field_enabled=is_dynamic_field_enabled,
    )


@pytest.mark.asyncio
async def test_client_databases_collections_ensure_and_load_polling(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证建库、建集合、索引载荷、加载态轮询、缓存复用与删除失效语义。

    Args: monkeypatch。
    """
    monkeypatch.setattr(milvus_client, "_LOAD_POLL_INTERVAL_S", 0.001)
    transport = InMemoryMilvusTransport(load_polls_before_ready=2)
    root_client = AsyncMilvusClient(
        dsn="milvus+http://root:s3cr3t@mv.local:19530/",
        transport=transport,
    )
    assert root_client.database == ""
    assert await root_client.ping() is True
    assert transport.requests[-1].endpoint == "/v2/vectordb/databases/list"
    assert transport.requests[-1].headers["Authorization"] == (
        "Bearer root:s3cr3t"
    )
    assert "dbName" not in transport.requests[-1].payload

    await root_client.ensure_database("vec_app")
    await root_client.ensure_database("vec_app")
    assert "vec_app" in await root_client.list_databases()
    await root_client.dispose()
    assert await root_client.ping() is False

    client = AsyncMilvusClient(
        dsn="milvus+http://root:s3cr3t@mv.local:19530/vec_app",
        transport=transport,
    )
    assert client.database == "vec_app"
    assert await client.ping() is True
    assert transport.requests[-1].endpoint == "/v2/vectordb/collections/list"
    assert transport.requests[-1].payload["dbName"] == "vec_app"

    spec = _sample_spec(has_nullable_field=True)
    assert await client.ensure_collection(spec) is True
    create_request = next(
        item
        for item in transport.requests
        if item.endpoint == "/v2/vectordb/collections/create"
    )
    schema = create_request.payload["schema"]
    assert isinstance(schema, dict)
    assert schema["enableDynamicField"] is False
    index_request = next(
        item
        for item in transport.requests
        if item.endpoint == "/v2/vectordb/indexes/create"
    )
    index_params = index_request.payload["indexParams"]
    assert isinstance(index_params, list)
    inverted = next(
        entry for entry in index_params if entry["indexType"] == "INVERTED"
    )
    assert "metricType" not in inverted
    assert "params" not in inverted

    calls_before_cached = len(transport.requests)
    assert await client.ensure_collection(spec) is False
    assert len(transport.requests) == calls_before_cached

    assert await client.has_collection(spec.name) is True
    assert await client.list_collections() == [spec.name]
    described = await client.describe_collection(spec.name)
    assert described["collectionName"] == spec.name

    await client.drop_collection(spec.name)
    await client.drop_collection(spec.name)
    assert await client.has_collection(spec.name) is False

    plain_spec = _sample_spec(
        name="plain_col", is_dynamic_field_enabled=True, has_indexes=False
    )
    assert await client.ensure_collection(plain_spec) is True
    plain_create = [
        item
        for item in transport.requests
        if item.endpoint == "/v2/vectordb/collections/create"
    ][-1]
    plain_schema = plain_create.payload["schema"]
    assert isinstance(plain_schema, dict)
    assert plain_schema["enableDynamicField"] is True
    await client.dispose()
    await client.dispose()


@pytest.mark.asyncio
async def test_client_search_resolves_and_caches_pk_on_fresh_client() -> None:
    """验证未建表的新客户端首次检索按真实主键惰性解析并缓存，后续不再重查。"""
    transport = InMemoryMilvusTransport(initial_databases=("vec_app",))
    writer = AsyncMilvusClient(
        dsn="milvus+http://mv.local:19530/vec_app", transport=transport
    )
    spec = _sample_spec()
    await writer.ensure_collection(spec)
    await writer.upsert(
        spec.name,
        [
            {
                "item_id": "row-001",
                "tag": "alpha",
                "is_active": True,
                "embedding": [1.0, 0.0, 0.0],
            }
        ],
    )

    reader = AsyncMilvusClient(
        dsn="milvus+http://mv.local:19530/vec_app", transport=transport
    )
    first_hits = await reader.search(
        spec.name,
        vector=[1.0, 0.0, 0.0],
        anns_field="embedding",
        limit=1,
        options=MilvusSearchOptions(output_fields=("tag",)),
    )
    assert len(first_hits) == 1
    assert first_hits[0].id == "row-001"
    assert first_hits[0].score == pytest.approx(1.0)
    assert first_hits[0].fields["tag"] == "alpha"
    describe_calls_first = sum(
        1
        for item in transport.requests
        if item.endpoint == "/v2/vectordb/collections/describe"
    )
    assert describe_calls_first == 1

    second_hits = await reader.search(
        spec.name,
        vector=[1.0, 0.0, 0.0],
        anns_field="embedding",
        limit=1,
        options=MilvusSearchOptions(output_fields=("tag",)),
    )
    assert second_hits[0].id == "row-001"
    describe_calls_second = sum(
        1
        for item in transport.requests
        if item.endpoint == "/v2/vectordb/collections/describe"
    )
    assert describe_calls_second == 1

    no_match = await reader.search(
        spec.name,
        vector=[1.0, 0.0, 0.0],
        anns_field="embedding",
        limit=1,
        options=MilvusSearchOptions(filter_expr='tag == "missing"'),
    )
    assert no_match == []
    assert milvus_transport.needs_primary_key_resolution("not-a-list") is False
    assert milvus_transport.needs_primary_key_resolution(["skip"]) is False
    assert (
        milvus_transport.needs_primary_key_resolution(
            [{"id": "direct", "distance": 0.9}]
        )
        is False
    )
    assert (
        milvus_transport.needs_primary_key_resolution(
            ["skip", {"chunk_id": "c1", "distance": 0.9}]
        )
        is True
    )
    direct_hits = milvus_transport.parse_search_hits(
        [{"id": "direct-1", "distance": 0.85, "tag": "t1"}],
        primary_key_field=None,
    )
    assert len(direct_hits) == 1
    assert direct_hits[0].id == "direct-1"
    assert direct_hits[0].fields == {"tag": "t1"}


@pytest.mark.asyncio
async def test_client_ensure_collection_existing_unloaded_and_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证已存在未加载集合补建索引与加载、以及加载等待超时抛 TIMEOUT。

    Args: monkeypatch。
    """
    monkeypatch.setattr(milvus_client, "_LOAD_POLL_INTERVAL_S", 0.001)
    monkeypatch.setattr(milvus_client, "_LOAD_POLL_TIMEOUT_S", 0.01)
    queued = QueuedMilvusTransport(
        [
            json_response(data={"has": True}),
            json_response(data={"loadState": "LoadStateNotLoad"}),
            json_response(code=1, message="index already exist"),
            json_response(data={}),
            json_response(data={"loadState": "LoadStateLoaded"}),
        ]
    )
    client = AsyncMilvusClient(
        dsn="milvus+http://mv.local:19530/db", transport=queued
    )
    spec = _sample_spec()
    assert await client.ensure_collection(spec) is False
    assert [item.endpoint for item in queued.requests] == [
        "/v2/vectordb/collections/has",
        "/v2/vectordb/collections/get_load_state",
        "/v2/vectordb/indexes/create",
        "/v2/vectordb/collections/load",
        "/v2/vectordb/collections/get_load_state",
    ]
    assert "Authorization" not in queued.requests[0].headers

    stuck_transport = QueuedMilvusTransport(
        [
            json_response(data={"has": True}),
            json_response(data={"loadState": "LoadStateNotLoad"}),
            json_response(data={}),
            json_response(data={}),
        ]
        + [json_response(data={"loadState": "LoadStateLoading"})] * 50
    )
    stuck_client = AsyncMilvusClient(
        dsn="milvus+http://mv.local:19530/db", transport=stuck_transport
    )
    with pytest.raises(MilvusError) as exc_info:
        await stuck_client.ensure_collection(spec)
    assert exc_info.value.kind is MilvusErrorKind.TIMEOUT


@pytest.mark.asyncio
async def test_client_concurrent_ensure_collection_double_check_cache() -> None:
    """验证并发调用 ensure_collection 在持锁二次检查后仅建表一次。"""
    gate = asyncio.Event()
    calls = 0

    class _SlowHasTransport(QueuedMilvusTransport):
        """模拟首次 has_collection 阻塞以构造并发竞争窗口。"""

        async def post(
            self,
            url: str,
            *,
            payload: Mapping[str, object],
            headers: Mapping[str, str],
            timeout_s: float,
        ) -> tuple[int, bytes]:
            """在首次检查存在性时让出协程调度权。

            Args: url, payload, headers, timeout_s。
            """
            nonlocal calls
            calls += 1
            if calls == 1:
                gate.set()
                await asyncio.sleep(0.01)
            return await super().post(
                url, payload=payload, headers=headers, timeout_s=timeout_s
            )

    transport = _SlowHasTransport(
        [
            json_response(data={"has": True}),
            json_response(data={"loadState": "LoadStateLoaded"}),
        ]
    )
    client = AsyncMilvusClient(
        dsn="milvus+http://mv.local:19530/db", transport=transport
    )
    spec = _sample_spec()
    first = asyncio.create_task(client.ensure_collection(spec))
    await gate.wait()
    second = asyncio.create_task(client.ensure_collection(spec))
    results = await asyncio.gather(first, second)
    assert results == [False, False]
    assert len(transport.requests) == 2


@pytest.mark.asyncio
async def test_client_batch_upsert_get_query_count_search_and_delete() -> None:
    """验证超 500 条批写/批查/批删、计数、过滤查询、向量检索与缓存失效。"""
    transport = InMemoryMilvusTransport(
        initial_databases=("vec_app",),
        is_returning_empty_delete_data=True,
    )
    client = AsyncMilvusClient(
        dsn="milvus+http://mv.local:19530/vec_app", transport=transport
    )
    spec = _sample_spec()
    await client.ensure_collection(spec)

    assert await client.upsert(spec.name, []) == 0
    rows = [
        {
            "item_id": f"id-{number:04d}",
            "tag": "alpha" if number < 10 else "beta",
            "is_active": number % 2 == 0,
            "embedding": [1.0, 0.0, 0.0] if number == 0 else [0.0, 1.0, 0.0],
        }
        for number in range(1005)
    ]
    assert await client.upsert(spec.name, rows) == 1005
    upsert_calls = [
        item
        for item in transport.requests
        if item.endpoint == "/v2/vectordb/entities/upsert"
    ]
    assert [len(item.payload["data"]) for item in upsert_calls] == [  # type: ignore[arg-type]  # 测试载荷结构已知为列表
        500,
        500,
        5,
    ]

    assert await client.count(spec.name) == 1005
    count_request = transport.requests[-1]
    assert "limit" not in count_request.payload
    assert count_request.payload["consistencyLevel"] == "Strong"
    assert await client.count(spec.name, filter_expr='tag == "alpha"') == 10

    unfiltered = await client.query(spec.name, output_fields=("item_id",))
    assert len(unfiltered) == 1005
    assert transport.requests[-1].payload["limit"] == 16384

    paged = await client.query(
        spec.name,
        filter_expr='tag == "alpha"',
        output_fields=("tag",),
        limit=3,
        offset=2,
        consistency_level="Bounded",
    )
    assert len(paged) == 3
    assert transport.requests[-1].payload["consistencyLevel"] == "Bounded"

    assert await client.get(spec.name, []) == []
    fetched = await client.get(
        spec.name,
        [f"id-{number:04d}" for number in range(502)],
        output_fields=("tag",),
    )
    assert len(fetched) == 502
    assert len(await client.get(spec.name, ["id-0000"])) == 1

    assert (
        await client.search(
            spec.name, vector=[1.0, 0.0, 0.0], anns_field="embedding", limit=0
        )
        == []
    )
    hits = await client.search(
        spec.name,
        vector=[1.0, 0.0, 0.0],
        anns_field="embedding",
        limit=2,
        options=MilvusSearchOptions(
            filter_expr='tag == "alpha"',
            output_fields=("tag",),
            metric_type="COSINE",
            search_params={"ef": 64},
            consistency_level="Session",
            timeout_s=4.5,
        ),
    )
    assert hits[0].id == "id-0000"
    assert hits[0].score == pytest.approx(1.0)
    assert hits[0].fields["tag"] == "alpha"
    assert transport.requests[-1].payload["consistencyLevel"] == "Session"
    assert transport.requests[-1].timeout_s == 4.5

    assert await client.delete(spec.name) == 0
    with pytest.raises(ValueError, match="不能同时提供"):
        await client.delete(spec.name, filter_expr='tag == "a"', ids=["id-1"])

    assert await client.delete(spec.name, ids=["id-0000"]) == 1
    client._pk_fields.clear()
    deleted_ids = await client.delete(
        spec.name, ids=[f"id-{number:04d}" for number in range(1, 502)]
    )
    assert deleted_ids == 501
    assert await client.count(spec.name) == 503

    transport.is_returning_empty_delete_data = False
    assert await client.delete(spec.name, filter_expr='tag == "beta"') == 503
    assert await client.count(spec.name) == 0

    await transport.post(
        "http://mv.local:19530/v2/vectordb/collections/drop",
        payload={"dbName": "vec_app", "collectionName": spec.name},
        headers={},
        timeout_s=1.0,
    )
    with pytest.raises(MilvusError) as missing_error:
        await client.upsert(spec.name, [rows[0]])
    assert missing_error.value.is_collection_not_found is True
    assert spec.name not in client._ensured_collections
    assert await client.ensure_collection(spec) is True


@pytest.mark.asyncio
async def test_client_retry_policy_and_malformed_responses() -> None:
    """验证只读连接故障重试一次、超时/鉴权/写操作绝不重试与异常载荷处理。"""
    read_retry = QueuedMilvusTransport(
        [
            OSError("reset"),
            json_response(data=["col_a"]),
            json_response(code=1, message="bad gateway", status_code=503),
            json_response(code=1, message="still down", status_code=503),
            TimeoutError("slow"),
            json_response(code=1801, message="unauthenticated"),
            json_response(code=1100, message="invalid parameter"),
        ]
    )
    client = AsyncMilvusClient(
        dsn="milvus+http://root:top-secret-pw@mv.local:19530/vec_app",
        transport=read_retry,
    )
    assert await client.list_collections() == ["col_a"]
    assert len(read_retry.requests) == 2

    with pytest.raises(MilvusError) as conn_error:
        await client.list_collections()
    assert conn_error.value.kind is MilvusErrorKind.CONNECTION
    assert len(read_retry.requests) == 4
    assert "top-secret-pw" not in str(conn_error.value)

    for expected_kind in (
        MilvusErrorKind.TIMEOUT,
        MilvusErrorKind.AUTH,
        MilvusErrorKind.DATA_ERROR,
    ):
        before = len(read_retry.requests)
        with pytest.raises(MilvusError) as error_info:
            await client.list_collections()
        assert error_info.value.kind is expected_kind
        assert len(read_retry.requests) == before + 1

    write_no_retry = QueuedMilvusTransport([OSError("drop"), OSError("drop2")])
    write_client = AsyncMilvusClient(
        dsn="milvus+http://mv.local:19530/vec_app", transport=write_no_retry
    )
    with pytest.raises(MilvusError) as write_error:
        await write_client.upsert("col_a", [{"id": "1"}])
    assert write_error.value.kind is MilvusErrorKind.CONNECTION
    assert write_error.value.is_retryable is False
    assert len(write_no_retry.requests) == 1

    with pytest.raises(MilvusError):
        await write_client.drop_collection("col_a")
    assert len(write_no_retry.requests) == 2

    edge_transport = QueuedMilvusTransport(
        [
            (200, b"not-json"),
            (200, b"[]"),
            (200, b"{}"),
            json_response(data="not-a-list"),
            json_response(data="not-a-dict"),
            json_response(
                data={
                    "fields": [
                        "invalid-entry",
                        {"name": "", "primaryKey": True},
                        {"name": "x", "primaryKey": False},
                    ]
                }
            ),
            json_response(
                data=[
                    "skip-non-mapping",
                    {"custom_pk": "p1", "distance": 0.9, "extra": 1},
                ]
            ),
            json_response(data=[{"distance": 0.5}]),
            json_response(data=[{"count(*)": "12"}]),
            json_response(data=[]),
            json_response(data="non-mapping"),
            json_response(data="non-mapping"),
            json_response(data="non-list"),
            json_response(data="non-list"),
            json_response(data="non-dict"),
            json_response(data="non-mapping"),
            json_response(code=100, message="collection not found"),
            MilvusError("transport-milvus", kind=MilvusErrorKind.AUTH),
            (200, b""),
            OSError("offline"),
            OSError("offline"),
        ]
    )
    edge_client = AsyncMilvusClient(
        dsn="milvus+http://mv.local:19530/vec_app", transport=edge_transport
    )
    for _ in range(3):
        with pytest.raises(MilvusError) as bad_json:
            await edge_client.list_collections()
        assert bad_json.value.kind is MilvusErrorKind.UNKNOWN

    assert await edge_client.list_collections() == []
    assert await edge_client.has_collection("c1") is False
    with pytest.raises(MilvusError) as no_pk:
        await edge_client.delete("c1", ids=["k1"])
    assert no_pk.value.kind is MilvusErrorKind.DATA_ERROR

    edge_client._pk_fields["c1"] = "custom_pk"
    hits = await edge_client.search(
        "c1", vector=[1.0], anns_field="emb", limit=1
    )
    assert hits[0].id == "p1"
    with pytest.raises(MilvusError) as bad_hit:
        await edge_client.search("c1", vector=[1.0], anns_field="emb", limit=1)
    assert bad_hit.value.kind is MilvusErrorKind.UNKNOWN
    assert await edge_client.count("c1") == 12
    assert await edge_client.count("c1") == 0
    assert await edge_client.upsert("c1", [{"id": "1"}]) == 1
    assert await edge_client._get_load_state("c1") == ""
    assert (
        await edge_client.search("c1", vector=[1.0], anns_field="e", limit=1)
        == []
    )
    assert await edge_client.query("c1", filter_expr='tag == "a"') == []
    assert await edge_client.describe_collection("c1") == {}
    assert await edge_client.delete("c1", filter_expr='tag == "a"') == 0
    with pytest.raises(MilvusError) as missing_without_col:
        await edge_client.list_collections()
    assert missing_without_col.value.is_collection_not_found is True
    with pytest.raises(MilvusError) as transport_milvus:
        await edge_client.list_collections()
    assert transport_milvus.value.kind is MilvusErrorKind.AUTH
    with pytest.raises(MilvusError) as empty_body:
        await edge_client.list_collections()
    assert empty_body.value.kind is MilvusErrorKind.UNKNOWN
    assert await edge_client.ping() is False

    await edge_client.dispose()
    with pytest.raises(MilvusError, match="已关闭"):
        await edge_client.list_collections()


@pytest.mark.asyncio
async def test_lazy_httpx_transport_loader_and_missing_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证默认传输层惰性加载 httpx、复用客户端连接池及缺包错误语义。

    Args: monkeypatch。
    """
    real_import = importlib.import_module

    def missing_httpx(name: str, package: str | None = None) -> object:
        """拦截 httpx 模块导入以模拟未安装依赖环境。Args: name, package。"""
        if name == "httpx":
            raise ModuleNotFoundError("No module named 'httpx'")
        return real_import(name, package)

    monkeypatch.setattr(
        milvus_transport.importlib, "import_module", missing_httpx
    )
    missing_transport = milvus_transport.HttpxMilvusTransport(
        profile=PoolProfile()
    )
    with pytest.raises(MilvusError, match="未安装 httpx") as missing_error:
        await missing_transport.post(
            "http://mv.local:19530/v2/vectordb/databases/list",
            payload={},
            headers={},
            timeout_s=1.0,
        )
    assert missing_error.value.kind is MilvusErrorKind.CONNECTION
    assert missing_error.value.is_retryable is False
    await missing_transport.aclose()

    created_clients: list[object] = []

    class _FakeResponse:
        """模拟 httpx 响应对象。"""

        status_code = 200
        content = b'{"code": 0, "data": ["default"]}'

    class _FakeAsyncClient:
        """模拟 httpx.AsyncClient 以校验构造参数、调用与释放。"""

        def __init__(self, *, timeout: object, limits: object) -> None:
            """记录超时与连接池配置。Args: timeout, limits。"""
            self.timeout = timeout
            self.limits = limits
            self.post_calls = 0
            self.is_closed = False
            created_clients.append(self)

        async def post(self, url: str, **kwargs: object) -> _FakeResponse:
            """递增请求计数并返回成功响应。Args: url, kwargs。"""
            del url, kwargs
            self.post_calls += 1
            return _FakeResponse()

        async def aclose(self) -> None:
            """标记异步客户端已关闭。"""
            self.is_closed = True

    fake_module = ModuleType("httpx")
    fake_module.Timeout = lambda **kwargs: ("timeout", kwargs)  # type: ignore[attr-defined]  # 模拟动态模块属性
    fake_module.Limits = lambda **kwargs: ("limits", kwargs)  # type: ignore[attr-defined]  # 模拟动态模块属性
    fake_module.AsyncClient = _FakeAsyncClient  # type: ignore[attr-defined]  # 模拟动态模块属性

    monkeypatch.setattr(
        milvus_transport.importlib,
        "import_module",
        lambda name, package=None: (
            fake_module if name == "httpx" else real_import(name, package)
        ),
    )
    client = AsyncMilvusClient(dsn="milvus+http://mv.local:19530/")
    assert await client.list_databases() == ["default"]
    assert await client.list_databases() == ["default"]
    assert len(created_clients) == 1
    fake_instance = created_clients[0]
    assert isinstance(fake_instance, _FakeAsyncClient)
    assert fake_instance.post_calls == 2
    await client.dispose()
    assert fake_instance.is_closed is True

    broken_module = ModuleType("httpx")
    broken_module.Timeout = "not-callable"  # type: ignore[attr-defined]  # 模拟非法成员
    monkeypatch.setattr(
        milvus_transport.importlib,
        "import_module",
        lambda name, package=None: (
            broken_module if name == "httpx" else real_import(name, package)
        ),
    )
    broken_transport = milvus_transport.HttpxMilvusTransport(
        profile=PoolProfile()
    )
    with pytest.raises(TypeError, match="不可调用"):
        await broken_transport.post(
            "http://mv.local:19530/v2/vectordb/databases/list",
            payload={},
            headers={},
            timeout_s=1.0,
        )

"""验证知识库各异步入口在读取模型目录快照前按 TTL 刷新目录。"""

from __future__ import annotations

import uuid
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any, cast

import pytest

from knowledge_server.apps.chat.deps import get_advance_deps
from knowledge_server.apps.chat.services import advance_service
from knowledge_server.apps.chat.services.citations import Ledger
from knowledge_server.apps.chat.services.scope import ALL_BASES
from knowledge_server.apps.chat.services.tools.knowledge import SEARCH
from knowledge_server.apps.knowledge.api import bases as bases_api
from knowledge_server.apps.knowledge.api import search as search_api
from knowledge_server.apps.knowledge.schemas import (
    AskIn,
    KnowledgeBaseIn,
    KnowledgeBaseMetadataIn,
    SearchIn,
)
from knowledge_server.apps.knowledge.services import search_service
from knowledge_server.apps.knowledge.services.embedding import (
    EmbeddingSpace,
    NullEmbedder,
    space,
)
from knowledge_server.apps.knowledge.services.embedding.catalog import (
    CatalogEmbedder,
    CatalogTransport,
)
from knowledge_server.apps.knowledge.services.indexing import (
    IndexPair,
    Scored,
)
from knowledge_server.apps.knowledge.services.llm import ResponderAnswerer
from knowledge_server.apps.knowledge.services.reranking import build_reranker
from knowledge_server.apps.knowledge.services.retrieval.agentic import Agentic
from knowledge_server.apps.knowledge.services.retrieval.hybrid import Hybrid
from knowledge_server.apps.knowledge.services.retrieval.ports import (
    RetrievalRequest,
    RetrievalResult,
    RetrievalUnavailable,
)
from knowledge_server.apps.knowledge.services.retrieval.vector_search import (
    _encoder_for,
    retrieve_vectors,
)
from knowledge_server.llm_adapters import AdapterDeps, CatalogChatAdapter
from knowledge_server.llm_purposes import (
    PURPOSE_CHAT,
    PURPOSE_EMBEDDING,
    PURPOSE_RERANK,
)
from knowledge_server.schema import SchemaFacts
from lib.resilience import CircuitBreaker
from llmcore import CatalogCache, DynamicRerankAdapter, ModelCatalog
from llmcore.embedding_snapshot import EmbeddingBatch


class _UpdatingCatalogClient:
    """可动态替换返回目录并统计拉取次数的模拟客户端。"""

    def __init__(self) -> None:
        """初始化模拟目录客户端与调用计数。"""
        self.calls = 0
        self.current = ModelCatalog(providers=(), assignments=())

    async def fetch(self) -> ModelCatalog:
        """返回当前配置的模型目录并累加调用次数。"""
        self.calls += 1
        return self.current


def _populated_catalog() -> ModelCatalog:
    """构造包含对话、嵌入与重排分配的测试模型目录。"""
    return ModelCatalog.from_wire(
        {
            "providers": [
                {
                    "id": "p1",
                    "name": "Local",
                    "kind": "openai_compat",
                    "base_url": "http://llm.local/v1",
                    "api_key": "sk-test",
                    "enabled": True,
                    "dialect": "openai",
                    "models": [
                        {
                            "name": "chat-1",
                            "kind": "chat",
                            "enabled": True,
                            "context_tokens": 32000,
                        },
                        {
                            "name": "emb-1",
                            "kind": "embedding",
                            "enabled": True,
                            "dimensions": 1024,
                        },
                        {
                            "name": "rr-1",
                            "kind": "rerank",
                            "enabled": True,
                        },
                    ],
                }
            ],
            "assignments": [
                {
                    "purpose": PURPOSE_CHAT,
                    "provider_id": "p1",
                    "model_name": "chat-1",
                },
                {
                    "purpose": PURPOSE_EMBEDDING,
                    "provider_id": "p1",
                    "model_name": "emb-1",
                },
                {
                    "purpose": PURPOSE_RERANK,
                    "provider_id": "p1",
                    "model_name": "rr-1",
                },
            ],
        }
    )


async def _stale_cache() -> tuple[CatalogCache, _UpdatingCatalogClient]:
    """构造已过期且上游已更新的模型目录缓存与客户端。"""
    now = [0.0]
    client = _UpdatingCatalogClient()
    cache = CatalogCache(client, ttl_s=10.0, clock=lambda: now[0])
    await cache.refresh()
    client.current = _populated_catalog()
    now[0] = 100.0
    return cache, client


class _BaseReadSession:
    """提供空上下文与固定确认结果的模拟只读异步会话。"""

    def __init__(self, base: Any) -> None:
        """绑定预置知识库记录。Args: base。"""
        self.base = base
        self.info: dict[object, object] = {}
        self.get_calls = 0
        self.scalar_calls = 0

    async def get(self, *_args: object, **_kwargs: object) -> Any:
        """记录主键查询并返回预置知识库。Args: _args, _kwargs。"""
        self.get_calls += 1
        return self.base

    async def execute(self, *_args: object, **_kwargs: object) -> Any:
        """返回预置知识库的已发布空间与代次。Args: _args, _kwargs。"""
        published = (
            self.base.embedding_space_id,
            self.base.active_embedding_generation_id,
        )
        return SimpleNamespace(one_or_none=lambda: published)

    async def scalar(self, *_args: object, **_kwargs: object) -> Any:
        """记录共享锁复核查询并返回预置知识库。Args: _args, _kwargs。"""
        self.scalar_calls += 1
        return self.base

    async def commit(self) -> None:
        """模拟提交只读事务。"""

    def in_transaction(self) -> bool:
        """返回未开启事务状态。"""
        return False


async def test_get_advance_deps_refreshes_stale_catalog() -> None:
    """验证装配对话依赖前会刷新已过期的模型目录。"""
    cache, client = await _stale_cache()
    settings = SimpleNamespace(
        chat_endpoint=lambda: None,
        model_timeout_s=10.0,
        model_context_tokens=32000,
        embedding_dimensions=1024,
        vector_engine="pgvector",
    )
    adapter = CatalogChatAdapter(
        deps=AdapterDeps(
            settings=cast("Any", settings),
            catalog=cache,
            tokens=cast("Any", object()),
        )
    )
    answerer = ResponderAnswerer(
        responder=cast("Any", object()),
        is_ready=lambda: adapter.supports("chat"),
    )
    container = SimpleNamespace(
        catalog=cache,
        answerer=answerer,
        embedder=NullEmbedder(),
        reranker=object(),
        schema=SchemaFacts(vector_dimensions=1024),
        settings=settings,
        database=SimpleNamespace(session=object()),
        vector_database=None,
        vector_milvus_client=None,
        responder=object(),
        skills=None,
    )
    caller = SimpleNamespace(permissions=frozenset())

    deps = await get_advance_deps(cast("Any", container), cast("Any", caller))

    assert client.calls == 2
    assert deps.context_chars > 0


async def test_search_service_ask_refreshes_catalog_before_agentic_checks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 search_service.ask 在执行智能体策略前显式刷新过期目录。

    Args: monkeypatch。
    """
    cache, client = await _stale_cache()
    settings = SimpleNamespace(chat_endpoint=lambda: None, model_timeout_s=10.0)
    adapter = CatalogChatAdapter(
        deps=AdapterDeps(
            settings=cast("Any", settings),
            catalog=cache,
            tokens=cast("Any", object()),
        )
    )
    answerer = ResponderAnswerer(
        responder=cast("Any", object()),
        is_ready=lambda: adapter.supports("chat"),
    )
    reranker = build_reranker(
        DynamicRerankAdapter(
            resolve=lambda: cache.snapshot().rerank_endpoint(
                PURPOSE_RERANK, timeout_s=10.0
            ),
            refresh=cache.refresh,
        ),
        CircuitBreaker("r", 3, 30.0),
    )
    strategy = Agentic(
        hybrid=cast("Any", object()), answerer=answerer, reranker=reranker
    )
    base_id = uuid.uuid4()
    base = SimpleNamespace(
        id=base_id,
        name="工艺库",
        retrieval_strategy="agentic",
        embedding_space_id=None,
        active_embedding_generation_id=None,
        embedding_model=None,
        dimensions=None,
    )

    async def _read_base(_session: object, _id: uuid.UUID) -> Any:
        """返回预置知识库。Args: _session, _id。"""
        return base

    async def _gathered(
        _self: Agentic, _session: object, request: RetrievalRequest
    ) -> tuple[list[Any], int, bool, str]:
        """校验请求携带预加载库并返回空结果。Args: _self, _session, request。"""
        assert request.base is base
        return ([], 1, True, "")

    monkeypatch.setattr(search_service.library_service, "read_base", _read_base)
    monkeypatch.setattr(Agentic, "_gathered", _gathered)
    result = await search_service.ask(
        cast("Any", _BaseReadSession(base)),
        (strategy,),
        base_id,
        AskIn(question="温度", strategy="agentic"),
        refresh=cache.refresh,
    )

    assert client.calls == 2
    assert reranker.can_rerank is True
    assert result.strategy == "agentic"


async def test_search_service_and_chat_tool_refresh_and_reuse_base(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证检索入口与长连接对话工具在过期后刷新目录并复用库名称与行记录。

    Args: monkeypatch。
    """
    now = [0.0]
    client = _UpdatingCatalogClient()
    cache = CatalogCache(client, ttl_s=10.0, clock=lambda: now[0])
    await cache.refresh()

    embedder = CatalogEmbedder(
        CatalogTransport(cache, lambda: None, 10.0), 8192
    )
    reranker = build_reranker(
        DynamicRerankAdapter(
            resolve=lambda: cache.snapshot().rerank_endpoint(
                PURPOSE_RERANK, timeout_s=10.0
            ),
            refresh=cache.refresh,
        ),
        CircuitBreaker("r2", 3, 30.0),
    )

    class _Keyword:
        """返回空命中的模拟关键词检索器。"""

        async def search(
            self, _session: object, _query: object
        ) -> list[Scored]:
            """返回空的关键词命中列表。Args: _session, _query。"""
            return []

    class _Vector:
        """返回空命中的模拟向量检索器。"""

        async def search(
            self, _session: object, _query: object
        ) -> list[Scored]:
            """返回空的向量命中列表。Args: _session, _query。"""
            return []

    hybrid = Hybrid(
        indexes=IndexPair(
            vector=cast("Any", _Vector()), keyword=cast("Any", _Keyword())
        ),
        embedder=embedder,
        reranker=reranker,
    )
    base_id = uuid.uuid4()
    base = SimpleNamespace(
        id=base_id,
        name="操作手册库",
        retrieval_strategy="hybrid",
        embedding_space_id=None,
        active_embedding_generation_id=None,
        embedding_model=None,
        dimensions=None,
    )
    read_calls = 0

    async def _read_base(_session: object, _id: uuid.UUID) -> Any:
        """记录 read_base 调用次数并返回预置知识库。Args: _session, _id。"""
        nonlocal read_calls
        read_calls += 1
        return base

    monkeypatch.setattr(search_service.library_service, "read_base", _read_base)

    client.current = _populated_catalog()
    now[0] = 100.0
    session = _BaseReadSession(base)
    out = await search_service.search(
        cast("Any", session),
        (hybrid,),
        base_id,
        SearchIn(query="温度"),
        refresh=cache.refresh,
    )
    assert client.calls == 2
    assert embedder.can_embed is True
    assert reranker.can_rerank is True
    assert session.get_calls == 0
    assert read_calls == 1
    assert out.strategy == "hybrid"

    now[0] = 200.0
    read_calls = 0

    class _Db:
        """提供固定只读会话上下文的数据库替身。"""

        @asynccontextmanager
        async def session(self) -> Any:
            """产出预置模拟只读会话。"""
            yield _BaseReadSession(base)

    settings = SimpleNamespace(
        chat_endpoint=lambda: None,
        model_timeout_s=10.0,
        model_context_tokens=32000,
        embedding_dimensions=1024,
        vector_engine="pgvector",
    )
    adapter = CatalogChatAdapter(
        deps=AdapterDeps(
            settings=cast("Any", settings),
            catalog=cache,
            tokens=cast("Any", object()),
        )
    )
    container = SimpleNamespace(
        catalog=cache,
        answerer=ResponderAnswerer(
            responder=cast("Any", object()),
            is_ready=lambda: adapter.supports("chat"),
        ),
        embedder=embedder,
        reranker=reranker,
        schema=SchemaFacts(vector_dimensions=1024),
        settings=settings,
        database=_Db(),
        vector_database=None,
        vector_milvus_client=None,
        responder=object(),
        skills=None,
    )
    await get_advance_deps(
        cast("Any", container),
        cast("Any", SimpleNamespace(permissions=frozenset())),
    )
    assert client.calls == 3

    now[0] = 300.0
    monkeypatch.setattr(advance_service, "strategies_of", lambda _c: (hybrid,))
    deps_with_hybrid = await get_advance_deps(
        cast("Any", container),
        cast("Any", SimpleNamespace(permissions=frozenset())),
    )
    assert client.calls == 4
    now[0] = 400.0
    registry = deps_with_hybrid.tools(ALL_BASES, Ledger())
    tool_out = await registry.run(
        SEARCH, {"base_id": str(base_id), "query": "温度"}
    )
    assert client.calls == 5
    assert read_calls == 1
    assert tool_out["strategy"] == "hybrid"


async def test_vector_search_reuses_preloaded_base_and_keeps_for_share() -> (
    None
):
    """验证携带预加载库时跳过释放前主键查询并保留释放后共享锁核验。"""
    base_id = uuid.uuid4()
    gen_id = uuid.uuid4()
    active_space = EmbeddingSpace("space-1", "emb-1", 4)
    base = SimpleNamespace(
        id=base_id,
        embedding_space_id="space-1",
        embedding_model="emb-1",
        dimensions=4,
        active_embedding_generation_id=gen_id,
    )

    class _Embedder:
        """返回匹配向量批次的最小快照嵌入器。"""

        id = "fake"
        dimensions = 4
        model = "emb-1"
        max_input_tokens = 128
        can_embed = True
        space = active_space

        async def embed(self, _texts: Any) -> list[list[float]]:
            """返回固定四维向量。Args: _texts。"""
            return [[0.1, 0.2, 0.3, 0.4]]

        async def embed_batch(self, _texts: Any) -> EmbeddingBatch:
            """返回携带目标空间标识的向量批次。Args: _texts。"""
            return EmbeddingBatch("space-1", "emb-1", [[0.1, 0.2, 0.3, 0.4]])

    class _VectorIndex:
        """记录向量查询参数的模拟向量索引。"""

        def __init__(self) -> None:
            """初始化已捕获查询列表。"""
            self.queries: list[Any] = []

        async def search(self, _session: object, query: Any) -> list[Scored]:
            """记录查询并返回空命中。Args: _session, query。"""
            self.queries.append(query)
            return []

    session = _BaseReadSession(base)
    vector_index = _VectorIndex()
    await retrieve_vectors(
        cast("Any", session),
        RetrievalRequest(
            base_id=base_id, query="温度", limit=5, base=cast("Any", base)
        ),
        cast("Any", _Embedder()),
        IndexPair(
            vector=cast("Any", vector_index), keyword=cast("Any", object())
        ),
        5,
    )
    assert session.get_calls == 0
    assert session.scalar_calls == 1
    assert len(vector_index.queries) == 1
    assert vector_index.queries[0].generation_id == gen_id

    missing_session = _BaseReadSession(None)
    with pytest.raises(RetrievalUnavailable, match="知识库不存在"):
        await retrieve_vectors(
            cast("Any", missing_session),
            RetrievalRequest(base_id=base_id, query="温度", limit=5),
            NullEmbedder(),
            IndexPair(
                vector=cast("Any", vector_index), keyword=cast("Any", object())
            ),
            5,
        )
    assert missing_session.get_calls == 1


def test_encoder_for_preserves_error_priority_without_rechecking_for_base() -> (
    None
):
    """验证编码器选取在未命中时仅查询一次当前空间并保持提示语优先级。"""
    active = EmbeddingSpace("space-b", "emb-b", 1024)

    class _CountingEmbedder:
        """统计空间访问次数的测试嵌入器。"""

        id = "fake"
        dimensions = 1024
        model = "emb-b"
        max_input_tokens = 128

        def __init__(self, current_space: EmbeddingSpace | None) -> None:
            """初始化当前空间与访问计数。Args: current_space。"""
            self._space = current_space
            self.space_reads = 0

        @property
        def space(self) -> EmbeddingSpace | None:
            """返回当前空间并累加读取次数。"""
            self.space_reads += 1
            return self._space

        @property
        def can_embed(self) -> bool:
            """返回当前是否存在可用空间。"""
            return self._space is not None

        async def embed(self, _texts: Any) -> list[list[float]]:
            """返回空向量列表。Args: _texts。"""
            return []

        async def embed_batch(self, _texts: Any) -> EmbeddingBatch:
            """返回空向量批次。Args: _texts。"""
            return EmbeddingBatch("space-b", "emb-b", [])

    no_model = _CountingEmbedder(None)
    with pytest.raises(RetrievalUnavailable) as caught_no_model:
        _encoder_for(
            cast(
                "Any",
                SimpleNamespace(embedding_space_id=None, embedding_model="old"),
            ),
            cast("Any", no_model),
        )
    assert caught_no_model.value.reason == space.NO_MODEL

    unverified = _CountingEmbedder(active)
    with pytest.raises(RetrievalUnavailable) as caught_unverified:
        _encoder_for(
            cast(
                "Any",
                SimpleNamespace(embedding_space_id=None, embedding_model="old"),
            ),
            cast("Any", unverified),
        )
    assert caught_unverified.value.reason == space.UNVERIFIED
    assert unverified.space_reads == 1

    unindexed = _CountingEmbedder(active)
    with pytest.raises(RetrievalUnavailable) as caught_unindexed:
        _encoder_for(
            cast(
                "Any",
                SimpleNamespace(embedding_space_id=None, embedding_model=None),
            ),
            cast("Any", unindexed),
        )
    assert caught_unindexed.value.reason == space.NO_SPACE
    assert unindexed.space_reads == 1

    mismatch = _CountingEmbedder(active)
    with pytest.raises(RetrievalUnavailable) as caught_mismatch:
        _encoder_for(
            cast(
                "Any",
                SimpleNamespace(
                    embedding_space_id="space-a", embedding_model="emb-a"
                ),
            ),
            cast("Any", mismatch),
        )
    assert caught_mismatch.value.reason == space.MISMATCH


async def test_bases_routes_refresh_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证知识库管理路由在执行前刷新模型目录。Args: monkeypatch。"""
    refreshed = 0

    class _Catalog:
        """累计目录刷新次数的模拟目录对象。"""

        async def refresh(self) -> None:
            """累加刷新次数。"""
            nonlocal refreshed
            refreshed += 1

    container = SimpleNamespace(
        catalog=_Catalog(),
        embedder=NullEmbedder(),
    )
    created_embeddings: list[Any] = []

    async def _create_base(
        _session: object, _body: object, _owner: object, embedding: Any
    ) -> object:
        """记录新建知识库收到的嵌入配置。

        Args: _session, _body, _owner, embedding。
        """
        created_embeddings.append(embedding)
        return "ok"

    async def _noop(*_args: object, **_kwargs: object) -> object:
        """返回成功占位的模拟服务函数。Args: _args, _kwargs。"""
        return "ok"

    async def _empty_list(
        *_args: object, **_kwargs: object
    ) -> tuple[list[Any], int]:
        """返回空分页列表的模拟查询函数。Args: _args, _kwargs。"""
        return ([], 0)

    monkeypatch.setattr(bases_api.library_service, "create_base", _create_base)
    monkeypatch.setattr(
        bases_api.crud.knowledge_base, "list_bases", _empty_list
    )
    monkeypatch.setattr(bases_api.library_service, "base_page", _noop)
    monkeypatch.setattr(bases_api.library_service, "read_base", _noop)
    monkeypatch.setattr(bases_api.library_service, "base_details", _noop)
    monkeypatch.setattr(bases_api.library_service, "update_metadata", _noop)

    actor = SimpleNamespace(user_id=uuid.uuid4())
    params = SimpleNamespace(offset=0, size=20)
    base_id = uuid.uuid4()

    await bases_api.create(
        cast("Any", None),
        cast("Any", container),
        cast("Any", actor),
        KnowledgeBaseIn(name="测试库"),
    )
    await bases_api.list_all(
        cast("Any", None),
        cast("Any", actor),
        cast("Any", params),
        cast("Any", container),
    )
    await bases_api.get_one(
        cast("Any", None),
        cast("Any", actor),
        base_id,
        cast("Any", container),
    )
    await bases_api.update_metadata(
        cast("Any", None),
        cast("Any", container),
        cast("Any", actor),
        base_id,
        KnowledgeBaseMetadataIn(name="新名"),
    )

    assert refreshed == 4
    assert created_embeddings == [
        bases_api.library_service.EmbeddingChoice(None, None, None)
    ]

    active_embedder = SimpleNamespace(
        id="fake",
        dimensions=1024,
        model="emb-1",
        max_input_tokens=128,
        can_embed=True,
        space=EmbeddingSpace("space-1", "emb-1", 1024),
        embed=lambda _texts: None,
        embed_batch=lambda _texts: None,
    )
    choice = bases_api._initial_embedding(
        cast("Any", SimpleNamespace(embedder=active_embedder))
    )
    assert choice == bases_api.library_service.EmbeddingChoice(
        "emb-1", 1024, "space-1"
    )


async def test_search_routes_refresh_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证检索与问答路由在执行前刷新模型目录。Args: monkeypatch。"""
    refreshed = 0

    class _Catalog:
        """累计目录刷新次数的模拟目录对象。"""

        async def refresh(self) -> None:
            """累加刷新次数。"""
            nonlocal refreshed
            refreshed += 1

    container = SimpleNamespace(catalog=_Catalog())

    async def _fake_search(*_args: object) -> RetrievalResult:
        """返回空命中检索结果。Args: _args。"""
        return RetrievalResult(hits=(), strategy="hybrid")

    monkeypatch.setattr(search_api, "_lanes", lambda _c: ())
    monkeypatch.setattr(search_api.search_service, "search", _fake_search)
    monkeypatch.setattr(search_api.search_service, "ask", _fake_search)

    actor = SimpleNamespace(user_id=uuid.uuid4())
    base_id = uuid.uuid4()
    await search_api.search(
        cast("Any", None),
        cast("Any", container),
        cast("Any", actor),
        base_id,
        SearchIn(query="温度"),
    )
    await search_api.ask(
        cast("Any", None),
        cast("Any", container),
        cast("Any", actor),
        base_id,
        AskIn(question="温度"),
    )

    assert refreshed == 2

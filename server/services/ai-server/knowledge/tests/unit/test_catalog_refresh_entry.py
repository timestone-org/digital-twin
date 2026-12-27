"""验证知识库各异步入口在读取模型目录快照前按 TTL 刷新目录。"""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from typing import Any, cast

import pytest

from knowledge_server.apps.chat.deps import get_advance_deps
from knowledge_server.apps.knowledge.api import bases as bases_api
from knowledge_server.apps.knowledge.api import search as search_api
from knowledge_server.apps.knowledge.schemas import (
    AskIn,
    KnowledgeBaseIn,
    KnowledgeBaseMetadataIn,
    SearchIn,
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
)
from knowledge_server.apps.knowledge.services.retrieval.vector_search import (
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


async def test_get_advance_deps_refreshes_stale_catalog() -> None:
    """验证装配对话依赖前会刷新已过期的模型目录。"""
    cache, client = await _stale_cache()
    settings = SimpleNamespace(
        chat_endpoint=lambda: None,
        model_timeout_s=10.0,
        model_context_tokens=32000,
        embedding_dimensions=1024,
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
        refresh=cache.refresh,
    )
    container = SimpleNamespace(
        catalog=cache,
        answerer=answerer,
        embedder=object(),
        reranker=object(),
        schema=SchemaFacts(vector_dimensions=1024),
        settings=settings,
        database=SimpleNamespace(session=object()),
        responder=object(),
        skills=None,
    )
    caller = SimpleNamespace(permissions=frozenset())

    deps = await get_advance_deps(cast("Any", container), cast("Any", caller))

    assert client.calls == 2
    assert deps.context_chars > 0


async def test_agentic_refreshes_catalog_before_checking_can_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证智能体检索在校验可用性前刷新过期目录。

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
        refresh=cache.refresh,
    )
    reranker = build_reranker(
        DynamicRerankAdapter(
            resolve=lambda: cache.snapshot().rerank_endpoint(
                PURPOSE_RERANK, timeout_s=10.0
            ),
            refresh=cache.refresh,
        ),
        CircuitBreaker("r", 3, 30.0),
        refresh=cache.refresh,
    )
    strategy = Agentic(
        hybrid=cast("Any", object()), answerer=answerer, reranker=reranker
    )

    async def _gathered(
        _self: Agentic, _session: object, _request: RetrievalRequest
    ) -> tuple[list[Any], int, bool, str]:
        """返回空收集结果的占位方法。

        Args: _self, _session, _request。
        """
        return ([], 1, True, "")

    monkeypatch.setattr(Agentic, "_gathered", _gathered)
    result = await strategy.retrieve(
        cast("Any", object()),
        RetrievalRequest(base_id=uuid.uuid4(), query="温度", limit=5),
    )

    assert client.calls == 2
    assert result.strategy == "agentic"


async def test_vector_search_refreshes_stale_catalog() -> None:
    """验证向量检索入口会刷新已过期的模型目录。"""
    cache, client = await _stale_cache()
    embedder = CatalogEmbedder(
        CatalogTransport(cache, lambda: None, 10.0), 8192
    )

    class _FakeSession:
        """始终返回空记录的模拟异步会话。"""

        async def get(self, *_args: object, **_kwargs: object) -> None:
            """模拟查询不到知识库记录。Args: _args, _kwargs。"""
            return None  # noqa: RET501

    with pytest.raises(Exception, match="知识库不存在"):
        await retrieve_vectors(
            cast("Any", _FakeSession()),
            RetrievalRequest(base_id=uuid.uuid4(), query="q", limit=5),
            embedder,
            cast("Any", object()),
            5,
        )

    assert client.calls == 2
    assert embedder.can_embed is True


async def test_hybrid_refreshes_stale_reranker_catalog() -> None:
    """验证混合检索入口会刷新已过期的重排目录。"""
    cache, client = await _stale_cache()
    reranker = build_reranker(
        DynamicRerankAdapter(
            resolve=lambda: cache.snapshot().rerank_endpoint(
                PURPOSE_RERANK, timeout_s=10.0
            ),
            refresh=cache.refresh,
        ),
        CircuitBreaker("r2", 3, 30.0),
        refresh=cache.refresh,
    )

    class _Keyword:
        """返回空命中的模拟关键词检索器。"""

        async def search(
            self, _session: object, _query: object
        ) -> list[Scored]:
            """返回空的关键词命中列表。Args: _session, _query。"""
            return []

    class _NoEmbedder:
        """标示不可用的模拟嵌入器。"""

        can_embed = False
        dimensions = 0
        model = None
        id = "none"

        async def embed(self, _texts: object) -> list[list[float]]:
            """返回空向量列表。Args: _texts。"""
            return []

    hybrid = Hybrid(
        indexes=IndexPair(
            vector=cast("Any", object()), keyword=cast("Any", _Keyword())
        ),
        embedder=cast("Any", _NoEmbedder()),
        reranker=reranker,
    )

    class _EmptySession:
        """模拟无记录且无事务的空数据库会话。"""

        async def get(self, *_args: object, **_kwargs: object) -> None:
            """模拟空查询结果。Args: _args, _kwargs。"""
            return None  # noqa: RET501

        async def rollback(self) -> None:
            """模拟空回滚操作。"""
            return None  # noqa: RET501

        def in_transaction(self) -> bool:
            """返回未开启事务状态。"""
            return False

    await hybrid.retrieve(
        cast("Any", _EmptySession()),
        RetrievalRequest(base_id=uuid.uuid4(), query="q", limit=5),
    )

    assert client.calls == 2
    assert reranker.can_rerank is True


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
        embedder=SimpleNamespace(can_embed=False, model=None, dimensions=0),
        embedding_choice=lambda: (None, None),
    )

    async def _noop(*_args: object, **_kwargs: object) -> object:
        """返回成功占位的模拟服务函数。Args: _args, _kwargs。"""
        return "ok"

    async def _empty_list(
        *_args: object, **_kwargs: object
    ) -> tuple[list[Any], int]:
        """返回空分页列表的模拟查询函数。Args: _args, _kwargs。"""
        return ([], 0)

    monkeypatch.setattr(bases_api.library_service, "create_base", _noop)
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

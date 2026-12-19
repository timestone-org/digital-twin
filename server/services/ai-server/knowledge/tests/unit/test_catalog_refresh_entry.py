"""知识库各异步入口在读取目录快照前必须按 TTL 刷新目录。"""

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
from knowledge_server.apps.knowledge.services.llm import ChatAnswerer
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
    def __init__(self) -> None:
        self.calls = 0
        self.current = ModelCatalog(providers=(), assignments=())

    async def fetch(self) -> ModelCatalog:
        self.calls += 1
        return self.current


def _populated_catalog() -> ModelCatalog:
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
    now = [0.0]
    client = _UpdatingCatalogClient()
    cache = CatalogCache(client, ttl_s=10.0, clock=lambda: now[0])
    await cache.refresh()
    client.current = _populated_catalog()
    now[0] = 100.0
    return cache, client


async def test_get_advance_deps_refreshes_stale_catalog() -> None:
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
    answerer = ChatAnswerer(
        adapter=adapter,
        breaker=CircuitBreaker("c", 3, 30.0),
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
    cache, client = await _stale_cache()
    settings = SimpleNamespace(chat_endpoint=lambda: None, model_timeout_s=10.0)
    adapter = CatalogChatAdapter(
        deps=AdapterDeps(
            settings=cast("Any", settings),
            catalog=cache,
            tokens=cast("Any", object()),
        )
    )
    answerer = ChatAnswerer(
        adapter=adapter,
        breaker=CircuitBreaker("c", 3, 30.0),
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
        return ([], 1, True, "")

    monkeypatch.setattr(Agentic, "_gathered", _gathered)
    result = await strategy.retrieve(
        cast("Any", object()),
        RetrievalRequest(base_id=uuid.uuid4(), query="温度", limit=5),
    )

    assert client.calls == 2
    assert result.strategy == "agentic"


async def test_vector_search_refreshes_stale_catalog() -> None:
    cache, client = await _stale_cache()
    embedder = CatalogEmbedder(
        CatalogTransport(cache, lambda: None, 10.0), 8192
    )

    class _FakeSession:
        async def get(self, *_args: object, **_kwargs: object) -> None:
            return None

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
        async def search(
            self, _session: object, _query: object
        ) -> list[Scored]:
            return []

    class _NoEmbedder:
        can_embed = False
        dimensions = 0
        model = None
        id = "none"

        async def embed(self, _texts: object) -> list[list[float]]:
            return []

    hybrid = Hybrid(
        indexes=IndexPair(
            vector=cast("Any", object()), keyword=cast("Any", _Keyword())
        ),
        embedder=cast("Any", _NoEmbedder()),
        reranker=reranker,
    )

    class _EmptySession:
        async def get(self, *_args: object, **_kwargs: object) -> None:
            return None

        async def rollback(self) -> None:
            return None

        def in_transaction(self) -> bool:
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
    refreshed = 0

    class _Catalog:
        async def refresh(self) -> None:
            nonlocal refreshed
            refreshed += 1

    container = SimpleNamespace(
        catalog=_Catalog(),
        embedder=SimpleNamespace(can_embed=False, model=None, dimensions=0),
        embedding_choice=lambda: (None, None),
    )

    async def _noop(*_args: object, **_kwargs: object) -> object:
        return "ok"

    async def _empty_list(
        *_args: object, **_kwargs: object
    ) -> tuple[list[Any], int]:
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
    refreshed = 0

    class _Catalog:
        async def refresh(self) -> None:
            nonlocal refreshed
            refreshed += 1

    container = SimpleNamespace(catalog=_Catalog())

    async def _fake_search(*_args: object) -> RetrievalResult:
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

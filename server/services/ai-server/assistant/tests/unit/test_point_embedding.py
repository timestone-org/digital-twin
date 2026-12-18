"""嵌入的数值校验、分段保全与上游形状失败。"""

import json
from collections.abc import Callable

import httpx
import pytest
from openai import AsyncOpenAI
from pydantic import SecretStr

from ai_server.apps.point_embeddings import services as service
from llmcore.catalog import (
    Assignment,
    ModelCatalog,
    ModelSpec,
    ProviderSpec,
)
from llmcore.endpoints import EmbeddingEndpoint
from llmcore.openai_embedding import OpenAiCompatEmbeddingAdapter

PROFILE = service.PointEmbeddingProfile(
    EmbeddingEndpoint(
        base_url="https://embed.test/v1",
        api_key=SecretStr("test-only"),
        model="test-model",
        timeout_s=1,
        dimensions=2,
    ),
    "test-model-v1",
)


def adapter_for(
    handler: Callable[[httpx.Request], httpx.Response],
) -> OpenAiCompatEmbeddingAdapter:
    client = AsyncOpenAI(
        api_key="test-only",
        base_url="https://embed.test/v1",
        max_retries=0,
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )
    return OpenAiCompatEmbeddingAdapter(
        client=client, model="test-model", dimensions=2
    )


@pytest.mark.parametrize(
    "vector", [[], [0.0, 0.0], [float("nan"), 1.0], [float("inf"), 1.0]]
)
def test_invalid_vectors_are_rejected(vector: list[float]) -> None:
    with pytest.raises(ValueError, match="嵌入向量"):
        service.normalized(vector)


def test_vector_normalization_preserves_direction() -> None:
    assert service.normalized([3.0, 4.0]) == [0.6, 0.8]


async def test_long_descriptions_are_split_and_pooled_without_losing_the_tail(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[str] = []

    def response(request: httpx.Request) -> httpx.Response:
        inputs = json.loads(request.content)["input"]
        seen.extend(inputs)
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "index": index,
                        "embedding": [1.0, 0.0] if index == 0 else [0.0, 1.0],
                    }
                    for index, _ in enumerate(inputs)
                ],
                "model": "test-model",
                "usage": {"prompt_tokens": 1, "total_tokens": 1},
            },
        )

    adapter = adapter_for(response)
    monkeypatch.setattr(service, "build_openai_embedding", lambda _: adapter)
    result = await service.embed_texts(PROFILE, ["温" * 256 + "压力"])
    assert seen == ["温" * 256, "压力"]
    assert result[0] == pytest.approx([0.70710678, 0.70710678])
    assert adapter.client.is_closed()


async def test_wrong_result_count_is_rejected_and_client_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = adapter_for(
        lambda _: httpx.Response(
            200,
            json={
                "data": [{"index": 0, "embedding": [1.0, 0.0]}],
                "model": "test-model",
            },
        )
    )
    monkeypatch.setattr(service, "build_openai_embedding", lambda _: adapter)
    with pytest.raises(ValueError, match="数量"):
        await service.embed_texts(PROFILE, ["温度", "压力"])
    assert adapter.client.is_closed()


async def test_embed_texts_rejects_unavailable_embedding_profile(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(service, "build_openai_embedding", lambda _: None)
    with pytest.raises(ValueError, match="嵌入档"):
        await service.embed_texts(PROFILE, ["温度"])


def _catalog(
    *assignments: tuple[str, str, str], is_dedicated_enabled: bool = True
) -> ModelCatalog:
    providers = (
        ProviderSpec(
            id="p-kb",
            name="知识库供应商",
            kind="openai_compat",
            base_url="https://kb.test/v1",
            api_key=SecretStr("kb-key"),
            is_enabled=True,
            models=(
                ModelSpec(
                    name="embed-kb",
                    kind="embedding",
                    dimensions=1024,
                ),
            ),
        ),
        ProviderSpec(
            id="p-search",
            name="智能搜索供应商",
            kind="openai_compat",
            base_url="https://search.test/v1",
            api_key=SecretStr("search-key"),
            is_enabled=is_dedicated_enabled,
            models=(
                ModelSpec(
                    name="embed-search",
                    kind="embedding",
                    dimensions=512,
                ),
            ),
        ),
    )
    return ModelCatalog(
        version="v1",
        providers=providers,
        assignments=tuple(
            Assignment(
                purpose=purpose, provider_id=provider_id, model_name=model
            )
            for purpose, provider_id, model in assignments
        ),
    )


def test_resolve_profile_prefers_platform_and_falls_back() -> None:
    fallback = service.resolve_profile(
        _catalog(("knowledge.embedding", "p-kb", "embed-kb"))
    )
    assert fallback is not None
    assert fallback.purpose == "knowledge.embedding"
    assert fallback.provider_name == "知识库供应商"
    assert fallback.model_name == "embed-kb"
    assert fallback.dimensions == 1024
    assert fallback.is_fallback is True

    dedicated = service.resolve_profile(
        _catalog(
            ("knowledge.embedding", "p-kb", "embed-kb"),
            ("platform.embedding", "p-search", "embed-search"),
        )
    )
    assert dedicated is not None
    assert dedicated.purpose == "platform.embedding"
    assert dedicated.provider_name == "智能搜索供应商"
    assert dedicated.model_name == "embed-search"
    assert dedicated.dimensions == 512
    assert dedicated.is_fallback is False
    assert dedicated.signature != fallback.signature


def test_resolve_profile_skips_fallback_when_dedicated_disabled() -> None:
    resolved = service.resolve_profile(
        _catalog(
            ("knowledge.embedding", "p-kb", "embed-kb"),
            ("platform.embedding", "p-search", "embed-search"),
            is_dedicated_enabled=False,
        )
    )
    assert resolved is None


async def test_embed_texts_splits_large_input_into_bounded_sub_batches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-165: 点位嵌入拆成 ≤10 条子批发送，兼容 DashScope 单次上限。"""
    batch_sizes: list[int] = []

    def response(request: httpx.Request) -> httpx.Response:
        inputs = json.loads(request.content)["input"]
        batch_sizes.append(len(inputs))
        return httpx.Response(
            200,
            json={
                "data": [
                    {"index": index, "embedding": [1.0, 0.0]}
                    for index, _ in enumerate(inputs)
                ],
                "model": "test-model",
                "usage": {"prompt_tokens": 1, "total_tokens": 1},
            },
        )

    adapter = adapter_for(response)
    monkeypatch.setattr(service, "build_openai_embedding", lambda _: adapter)
    texts = [f"点位-{index}" for index in range(25)]
    result = await service.embed_texts(PROFILE, texts)
    assert len(result) == 25
    assert batch_sizes == [10, 10, 5]
    assert adapter.client.is_closed()

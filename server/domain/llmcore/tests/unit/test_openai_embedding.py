"""嵌入那一路：维数对不上就抛，没配端点就是没接。"""

from dataclasses import dataclass, replace
from typing import Any

import httpx
import pytest
from openai import APIConnectionError, AuthenticationError
from pydantic import SecretStr

from llmcore.embedding_snapshot import embedding_identity
from llmcore.endpoints import EmbeddingEndpoint
from llmcore.errors import ModelRejected, ModelUnavailable
from llmcore.openai_embedding import (
    EMBEDDING_SOURCE,
    EmbeddingShapeChanged,
    OpenAiCompatEmbeddingAdapter,
    build_openai_embedding,
)


@dataclass(frozen=True)
class _Row:
    index: int
    embedding: list[float]


@dataclass(frozen=True)
class _Answer:
    data: list[_Row]


class _Embeddings:
    def __init__(self, rows: list[list[float]]) -> None:
        self._rows = rows
        self.seen: list[Any] = []

    async def create(self, *, model: str, input: list[str]) -> _Answer:
        self.seen.append((model, input))
        return _Answer(
            data=[
                _Row(index=index, embedding=one)
                for index, one in enumerate(self._rows)
            ]
        )


class _Client:
    def __init__(self, rows: list[list[float]]) -> None:
        self.embeddings = _Embeddings(rows)


def _adapter(
    rows: list[list[float]], dimensions: int = 3
) -> tuple[OpenAiCompatEmbeddingAdapter, _Client]:
    client = _Client(rows)
    made = OpenAiCompatEmbeddingAdapter(
        client=client,  # pyright: ignore[reportArgumentType]
        model="text-embedding",
        dimensions=dimensions,
    )
    return (made, client)


async def test_vectors_come_back_in_order() -> None:
    adapter, client = _adapter([[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]])
    made = await adapter.embed(["甲", "乙"])
    assert made == [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]]
    assert client.embeddings.seen == [("text-embedding", ["甲", "乙"])]


async def test_matryoshka_embedding_keeps_and_normalizes_the_prefix() -> None:
    adapter, _ = _adapter([[3.0, 4.0, 999.0, 999.0]], dimensions=2)
    projected = replace(adapter, source_dimensions=4)
    assert await projected.embed(["甲"]) == [[0.6, 0.8]]


@pytest.mark.parametrize("vector", [[3.0, 4.0, 9.0], [0.0, 0.0, 1.0, 1.0]])
async def test_matryoshka_embedding_rejects_wrong_width_or_zero_prefix(
    vector: list[float],
) -> None:
    adapter, _ = _adapter([vector], dimensions=2)
    with pytest.raises(EmbeddingShapeChanged):
        await replace(adapter, source_dimensions=4).embed(["甲"])


async def test_a_changed_dimension_raises_instead_of_being_stored() -> None:
    """⚠ 照单全收的话，旧条目与新条目算不出有意义的余弦，而表现只是
    「召回忽然变差了」——没有任何一处会报错。"""
    adapter, _ = _adapter([[1.0, 2.0]], dimensions=3)
    with pytest.raises(EmbeddingShapeChanged, match="2 维"):
        await adapter.embed(["甲"])


async def test_one_wrong_row_fails_the_whole_batch() -> None:
    """半批对半批不对时整批抛：混进去的那几条同样算不出有意义的余弦。"""
    adapter, _ = _adapter([[1.0, 2.0, 3.0], [1.0]], dimensions=3)
    with pytest.raises(EmbeddingShapeChanged):
        await adapter.embed(["甲", "乙"])


def test_no_endpoint_means_this_route_is_not_wired() -> None:
    """⚠ 给 `None` 而不是抛：消费方可以「只存不排」，而整个服务在没接嵌入时
    仍然要能起。"""
    assert build_openai_embedding(None) is None


def test_a_wired_endpoint_carries_its_dimensions() -> None:
    made = build_openai_embedding(
        EmbeddingEndpoint(
            base_url="http://endpoint/v1",
            api_key=SecretStr("key"),
            model="text-embedding",
            timeout_s=30.0,
            dimensions=1536,
        )
    )
    assert made is not None
    assert made.dimensions == 1536
    assert made.id == EMBEDDING_SOURCE


def test_the_source_name_is_a_wire_contract() -> None:
    """⚠ 落库的 `embedding_model` 旁边存的就是它，换名字会让存量条目看着
    像另一路算的。"""
    assert EMBEDDING_SOURCE == "openai-compat"


_REQUEST = httpx.Request("POST", "http://endpoint/v1/embeddings")


class _FailingEmbeddings:
    def __init__(self, error: Exception) -> None:
        self._error = error

    async def create(self, *, model: str, input: list[str]) -> _Answer:
        del model, input
        raise self._error


class _FailingClient:
    def __init__(self, error: Exception) -> None:
        self.embeddings = _FailingEmbeddings(error)


def _failing(error: Exception) -> OpenAiCompatEmbeddingAdapter:
    return OpenAiCompatEmbeddingAdapter(
        client=_FailingClient(error),  # pyright: ignore[reportArgumentType]
        model="text-embedding",
        dimensions=3,
    )


async def test_an_unreachable_endpoint_reads_as_unavailable() -> None:
    """⚠ 上游异常原样漏出去的话，每个消费方的全局处理器都只认得出「意料之外」，
    回的是 500 而不是「连不上端点」。"""
    adapter = _failing(APIConnectionError(request=_REQUEST))
    with pytest.raises(ModelUnavailable):
        await adapter.embed(["甲"])


async def test_bad_credentials_read_as_rejected() -> None:
    error = AuthenticationError(
        "", response=httpx.Response(401, request=_REQUEST), body=None
    )
    with pytest.raises(ModelRejected):
        await _failing(error).embed(["甲"])


@pytest.mark.parametrize("count", [0, 2], ids=["missing", "extra"])
async def test_batch_cardinality_must_match_the_requested_texts(
    count: int,
) -> None:
    adapter, _ = _adapter([[1.0, 2.0, 3.0]] * count)
    with pytest.raises(EmbeddingShapeChanged, match="条数"):
        await adapter.embed(["甲"])


def test_matryoshka_prefix_changes_embedding_space_identity() -> None:
    plain = embedding_identity(
        "https://endpoint.test/v1", "embed", 2048, "catalog"
    )
    projected = embedding_identity(
        "https://endpoint.test/v1",
        "embed",
        2048,
        "catalog",
        source_dimensions=4096,
    )
    assert plain != projected

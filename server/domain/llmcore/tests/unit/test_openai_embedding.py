"""验证 OpenAI 兼容嵌入适配器的维度校验、前缀归一化与错误映射契约。"""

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
    """模拟嵌入接口返回的单条向量记录。"""

    index: int
    embedding: list[float]


@dataclass(frozen=True)
class _Answer:
    """模拟嵌入接口的响应信封。"""

    data: list[_Row]


class _Embeddings:
    """模拟返回预设向量列表的嵌入接口。"""

    def __init__(self, rows: list[list[float]]) -> None:
        """初始化预设向量与调用记录。

        Args: rows。
        """
        self._rows = rows
        self.seen: list[Any] = []

    async def create(self, *, model: str, input: list[str]) -> _Answer:
        """记录请求参数并返回预设向量响应。

        Args: model, input。
        """
        self.seen.append((model, input))
        return _Answer(
            data=[
                _Row(index=index, embedding=one)
                for index, one in enumerate(self._rows)
            ]
        )


class _Client:
    """模拟持有嵌入接口的异步客户端。"""

    def __init__(self, rows: list[list[float]]) -> None:
        """初始化模拟客户端。

        Args: rows。
        """
        self.embeddings = _Embeddings(rows)


def _adapter(
    rows: list[list[float]], dimensions: int = 3
) -> tuple[OpenAiCompatEmbeddingAdapter, _Client]:
    """构造测试用嵌入适配器及模拟客户端。

    Args: rows, dimensions。
    """
    client = _Client(rows)
    made = OpenAiCompatEmbeddingAdapter(
        client=client,  # pyright: ignore[reportArgumentType]
        model="text-embedding",
        dimensions=dimensions,
    )
    return (made, client)


async def test_vectors_come_back_in_order() -> None:
    """验证嵌入向量按输入顺序返回并传递模型与文本列表。"""
    adapter, client = _adapter([[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]])
    made = await adapter.embed(["甲", "乙"])
    assert made == [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]]
    assert client.embeddings.seen == [("text-embedding", ["甲", "乙"])]


async def test_matryoshka_embedding_keeps_and_normalizes_the_prefix() -> None:
    """验证前缀截断配置会保留指定维度前缀并完成归一化。"""
    adapter, _ = _adapter([[3.0, 4.0, 999.0, 999.0]], dimensions=2)
    projected = replace(adapter, source_dimensions=4)
    assert await projected.embed(["甲"]) == [[0.6, 0.8]]


@pytest.mark.parametrize("vector", [[3.0, 4.0, 9.0], [0.0, 0.0, 1.0, 1.0]])
async def test_matryoshka_embedding_rejects_wrong_width_or_zero_prefix(
    vector: list[float],
) -> None:
    """验证源维度不匹配或前缀为零向量时拒绝输出。

    Args: vector。
    """
    adapter, _ = _adapter([vector], dimensions=2)
    with pytest.raises(EmbeddingShapeChanged):
        await replace(adapter, source_dimensions=4).embed(["甲"])


async def test_a_changed_dimension_raises_instead_of_being_stored() -> None:
    """验证返回向量维度与期望不一致时抛出异常。"""
    adapter, _ = _adapter([[1.0, 2.0]], dimensions=3)
    with pytest.raises(EmbeddingShapeChanged, match="2 维"):
        await adapter.embed(["甲"])


async def test_one_wrong_row_fails_the_whole_batch() -> None:
    """验证批量结果中存在单条维度异常时整批失败。"""
    adapter, _ = _adapter([[1.0, 2.0, 3.0], [1.0]], dimensions=3)
    with pytest.raises(EmbeddingShapeChanged):
        await adapter.embed(["甲", "乙"])


@pytest.mark.parametrize("source_dimensions", [0, 1, 2])
def test_matryoshka_embedding_rejects_non_shrinking_source_dimensions(
    source_dimensions: int,
) -> None:
    """验证构造期即拒绝原始维数不大于目标维数的非法配置。

    Args: source_dimensions。
    """
    with pytest.raises(EmbeddingShapeChanged, match="原始维数须大于目标维数"):
        OpenAiCompatEmbeddingAdapter(
            client=_Client([]),  # pyright: ignore[reportArgumentType]
            model="text-embedding",
            dimensions=2,
            source_dimensions=source_dimensions,
        )


def test_a_wired_endpoint_carries_its_dimensions() -> None:
    """验证有效端点配置构造的适配器携带维度与来源标识。"""
    made = build_openai_embedding(
        EmbeddingEndpoint(
            base_url="http://endpoint/v1",
            api_key=SecretStr("key"),
            model="text-embedding",
            timeout_s=30.0,
            dimensions=1536,
        )
    )
    assert made.dimensions == 1536
    assert made.id == EMBEDDING_SOURCE


def test_the_source_name_is_a_wire_contract() -> None:
    """验证嵌入来源标识常量保持约定取值。"""
    assert EMBEDDING_SOURCE == "openai-compat"


_REQUEST = httpx.Request("POST", "http://endpoint/v1/embeddings")  # 模拟请求


class _FailingEmbeddings:
    """模拟固定抛出指定异常的嵌入接口。"""

    def __init__(self, error: Exception) -> None:
        """初始化要抛出的异常实例。

        Args: error。
        """
        self._error = error

    async def create(self, *, model: str, input: list[str]) -> _Answer:
        """抛出预设异常以模拟上游失败。

        Args: model, input。
        """
        del model, input
        raise self._error


class _FailingClient:
    """模拟持有失败嵌入接口的异步客户端。"""

    def __init__(self, error: Exception) -> None:
        """初始化失败客户端。

        Args: error。
        """
        self.embeddings = _FailingEmbeddings(error)


def _failing(error: Exception) -> OpenAiCompatEmbeddingAdapter:
    """构造调用时会抛出指定异常的嵌入适配器。

    Args: error。
    """
    return OpenAiCompatEmbeddingAdapter(
        client=_FailingClient(error),  # pyright: ignore[reportArgumentType]
        model="text-embedding",
        dimensions=3,
    )


async def test_an_unreachable_endpoint_reads_as_unavailable() -> None:
    """验证端点连接失败映射为模型不可用异常。"""
    adapter = _failing(APIConnectionError(request=_REQUEST))
    with pytest.raises(ModelUnavailable):
        await adapter.embed(["甲"])


async def test_bad_credentials_read_as_rejected() -> None:
    """验证鉴权失败映射为模型拒绝异常。"""
    error = AuthenticationError(
        "", response=httpx.Response(401, request=_REQUEST), body=None
    )
    with pytest.raises(ModelRejected):
        await _failing(error).embed(["甲"])


@pytest.mark.parametrize("count", [0, 2], ids=["missing", "extra"])
async def test_batch_cardinality_must_match_the_requested_texts(
    count: int,
) -> None:
    """验证返回向量条数与输入文本条数不一致时抛出异常。

    Args: count。
    """
    adapter, _ = _adapter([[1.0, 2.0, 3.0]] * count)
    with pytest.raises(EmbeddingShapeChanged, match="条数"):
        await adapter.embed(["甲"])


def test_matryoshka_prefix_changes_embedding_space_identity() -> None:
    """验证启用源维度前缀配置会改变向量空间身份标识。"""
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

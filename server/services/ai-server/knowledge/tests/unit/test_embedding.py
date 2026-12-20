"""验证嵌入层适配器装配、不可用异常转换与向量空间快照契约。"""

from collections.abc import Sequence
from dataclasses import dataclass

import httpx
import pytest
from openai import APIConnectionError
from pydantic import SecretStr

from knowledge_server.apps.knowledge.services.embedding import (
    Embedder,
    EmbeddingUnavailable,
    NullEmbedder,
    RemoteEmbedder,
    build_embedder,
)
from llmcore.embedding_snapshot import EmbeddingBatch
from llmcore.endpoints import EmbeddingEndpoint
from llmcore.errors import ModelUnavailable

WINDOW = 512  # 测试嵌入输入窗口上限


def test_nothing_wired_gives_a_null_embedder() -> None:
    """验证未配置嵌入端点时返回空嵌入器实例。"""
    made = build_embedder(None, WINDOW)
    assert isinstance(made, NullEmbedder)
    assert made.can_embed is False
    assert made.dimensions == 0


async def test_the_null_embedder_raises_instead_of_returning_nothing() -> None:
    """验证空嵌入器调用时会抛出不可用异常。"""
    with pytest.raises(EmbeddingUnavailable):
        await NullEmbedder().embed(["甲"])


def test_a_wired_endpoint_can_embed() -> None:
    """验证已配置端点会装配为可用的嵌入器。"""
    made = build_embedder(
        EmbeddingEndpoint(
            base_url="http://endpoint/v1",
            api_key=SecretStr("key"),
            model="text-embedding",
            timeout_s=30.0,
            dimensions=1536,
        ),
        WINDOW,
    )
    assert made.can_embed is True
    assert made.dimensions == 1536
    assert made.max_input_tokens == WINDOW
    assert made.id == "openai-compat"


def test_both_paths_satisfy_the_protocol() -> None:
    """验证空嵌入器与装配结果均满足嵌入协议。"""
    assert isinstance(NullEmbedder(), Embedder)
    assert isinstance(build_embedder(None, WINDOW), Embedder)


@dataclass(frozen=True)
class _DownAdapter:
    """模拟端点不可达的嵌入适配器替身。"""

    id: str = "openai-compat"
    model: str = "text-embedding"
    dimensions: int = 4
    is_ready: bool = True

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """模拟连接嵌入端点失败。

        Args: texts。
        """
        del texts
        raise APIConnectionError(
            request=httpx.Request("POST", "http://endpoint/v1/embeddings")
        )


async def test_an_unreachable_endpoint_becomes_model_unavailable() -> None:
    """验证连接错误会转换为模型不可用异常。"""
    made = RemoteEmbedder(
        adapter=_DownAdapter(),  # pyright: ignore[reportArgumentType]
        max_input_tokens=WINDOW,
    )
    with pytest.raises(ModelUnavailable):
        await made.embed(["甲"])


async def test_request_uses_the_space_of_the_answered_batch() -> None:
    """验证批次结果保留响应发生时对应的向量空间标识。"""

    class Switching:
        """在调用过程中切换空间标识的模拟适配器。"""

        id = "synthetic"
        model = "equal-name"
        dimensions = 2
        is_ready = True
        identity = "first"

        async def embed(self, texts: Sequence[str]) -> list[list[float]]:
            """返回与输入等长的固定向量列表。

            Args: texts。
            """
            return [[1.0, 0.0] for _ in texts]

        async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
            """返回携带当前标识的嵌入批次并切换至新标识。

            Args: texts。
            """
            answered_by = self.identity
            self.identity = "second"
            return EmbeddingBatch(
                answered_by, self.model, await self.embed(texts)
            )

    remote = RemoteEmbedder(Switching(), WINDOW)
    starting = remote.space
    assert starting is not None
    assert starting.identity == "first"
    batch = await remote.embed_batch(["合成输入"])
    assert batch.identity == "first"
    assert batch.vectors == [[1.0, 0.0]]
    assert remote.space is not None
    assert remote.space.identity == "second"


async def test_absent_or_uncertified_adapter_cannot_claim_a_space() -> None:
    """验证缺席或未提供空间能力的适配器不可声明向量空间。"""
    assert NullEmbedder().space is None
    with pytest.raises(EmbeddingUnavailable):
        await NullEmbedder().embed_batch(["甲"])
    remote = RemoteEmbedder(_DownAdapter(), WINDOW)
    assert remote.space is None
    with pytest.raises(EmbeddingUnavailable):
        await remote.embed_batch(["甲"])

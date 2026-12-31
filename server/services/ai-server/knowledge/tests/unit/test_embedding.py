"""验证空嵌入器的协议实现、不可用异常与空空间声明契约。"""

import pytest

from knowledge_server.apps.knowledge.services.embedding import (
    Embedder,
    EmbeddingUnavailable,
    NullEmbedder,
)


def test_the_null_embedder_satisfies_the_protocol() -> None:
    """验证空嵌入器满足嵌入协议且标记为不可用。"""
    made = NullEmbedder()
    assert isinstance(made, Embedder)
    assert made.can_embed is False
    assert made.dimensions == 0
    assert made.model is None
    assert made.space is None


async def test_the_null_embedder_raises_instead_of_returning_nothing() -> None:
    """验证空嵌入器在向量化与批次调用时均抛出不可用异常。"""
    with pytest.raises(EmbeddingUnavailable):
        await NullEmbedder().embed(["甲"])
    with pytest.raises(EmbeddingUnavailable):
        await NullEmbedder().embed_batch(["甲"])

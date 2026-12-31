"""确定性测试模型与实际调用绑定的空间。"""

from collections.abc import Sequence

from knowledge_server.apps.knowledge.services.embedding import (
    EmbeddingSpace,
    EmbeddingUnavailable,
)
from llmcore.embedding_snapshot import EmbeddingBatch, embedding_identity


class CertifiedTestEmbedder:
    """提供绑定嵌入空间身份的确定性测试嵌入器基类。"""

    id: str
    model: str | None
    dimensions: int
    can_embed: bool

    @property
    def space(self) -> EmbeddingSpace | None:
        """返回当前测试嵌入器对应的嵌入空间标识。"""
        if not self.can_embed or self.model is None:
            return None
        return EmbeddingSpace(
            embedding_identity(
                "http://local-fixture", self.model, self.dimensions, self.id
            ),
            self.model,
            self.dimensions,
        )

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """生成输入文本对应的向量列表。Args: texts。"""
        raise NotImplementedError

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """生成附带空间身份的向量批次结果。Args: texts。"""
        space = self.space
        if space is None:
            raise EmbeddingUnavailable("fixture unavailable")
        return EmbeddingBatch(
            space.identity, space.model, await self.embed(texts)
        )

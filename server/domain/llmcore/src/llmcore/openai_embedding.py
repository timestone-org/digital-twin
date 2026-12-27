"""提供 OpenAI 兼容向量嵌入适配器及工厂函数。"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

from openai import AsyncOpenAI, OpenAIError

from llmcore.embedding_snapshot import EmbeddingBatch, embedding_identity
from llmcore.endpoints import EmbeddingEndpoint
from llmcore.errors import classified

EMBEDDING_SOURCE = "openai-compat"  # OpenAI 兼容嵌入来源标识


class EmbeddingShapeChanged(RuntimeError):
    """表示嵌入结果维数不符合预期配置。"""


class EmbeddingBatchMismatch(EmbeddingShapeChanged, ValueError):
    """表示嵌入返回项与输入文本无法一一对应。"""


@dataclass(frozen=True)
class OpenAiCompatEmbeddingAdapter:
    """将文本批量转换为定长向量的 OpenAI 兼容适配器。"""

    client: AsyncOpenAI
    model: str
    dimensions: int
    id: str = EMBEDDING_SOURCE
    # 当前嵌入适配器是否就绪
    is_ready: bool = True
    source_dimensions: int | None = None

    def __post_init__(self) -> None:
        """校验降维原始维数配置必须大于目标维数。"""
        if (
            self.source_dimensions is not None
            and self.source_dimensions <= self.dimensions
        ):
            raise EmbeddingShapeChanged("嵌入原始维数须大于目标维数")

    @property
    def identity(self) -> str:
        """返回当前适配器对应的向量空间标识。"""
        return embedding_identity(
            str(self.client.base_url),
            self.model,
            self.dimensions,
            self.id,
            source_dimensions=self.source_dimensions,
        )

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """将输入文本批量转换为带空间标识的向量结果。Args: texts。"""
        return EmbeddingBatch(
            self.identity, self.model, await self.embed(texts)
        )

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """将输入文本批量转换为与入参顺序一致的向量列表。

        Args: texts。
        """
        try:
            answer = await self.client.embeddings.create(
                model=self.model, input=list(texts)
            )
        except OpenAIError as error:
            raise classified(error) from error
        if len(answer.data) != len(texts):
            raise EmbeddingBatchMismatch("嵌入结果数量与输入条数不一致")
        ordered: dict[int, list[float]] = {}
        for row in answer.data:
            index = getattr(row, "index", None)
            if (
                type(index) is not int
                or not 0 <= index < len(texts)
                or index in ordered
            ):
                raise EmbeddingBatchMismatch(
                    "嵌入返回索引缺失、重复或超出输入范围"
                )
            ordered[index] = self._checked_vector(row.embedding)
        return [ordered[index] for index in range(len(texts))]

    def _checked_vector(self, raw: list[float]) -> list[float]:
        """校验向量维数并在配置需要时归一化缩维。Args: raw。"""
        expected = (
            self.source_dimensions
            if self.source_dimensions is not None
            else self.dimensions
        )
        if len(raw) != expected:
            raise EmbeddingShapeChanged(
                f"{self.model} 回了 {len(raw)} 维，配置要求 {expected} 维"
            )
        if self.source_dimensions is None:
            return list(raw)
        prefix = raw[: self.dimensions]
        norm = math.hypot(*prefix)
        if not math.isfinite(norm) or norm == 0:
            raise EmbeddingShapeChanged("嵌入向量无法归一化")
        return [value / norm for value in prefix]


def build_openai_embedding(
    endpoint: EmbeddingEndpoint,
) -> OpenAiCompatEmbeddingAdapter:
    """根据嵌入端点配置构造适配器。

    Args: endpoint。
    """
    return OpenAiCompatEmbeddingAdapter(
        client=AsyncOpenAI(
            base_url=endpoint.base_url,
            api_key=endpoint.api_key.get_secret_value(),
            timeout=endpoint.timeout_s,
            max_retries=0,
        ),
        model=endpoint.model,
        dimensions=endpoint.dimensions,
        source_dimensions=endpoint.source_dimensions,
    )

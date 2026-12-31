"""定义文本嵌入服务的抽象协议、数据契约与空实现。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from llmcore.embedding_snapshot import EmbeddingBatch


class EmbeddingUnavailable(RuntimeError):
    """表示当前环境未配置或无法使用嵌入服务。"""


@runtime_checkable
class Embedder(Protocol):
    """定义文本嵌入器的统一接口契约。"""

    @property
    def id(self) -> str:
        """返回当前嵌入器的来源标识。"""
        ...

    @property
    def dimensions(self) -> int:
        """返回输出向量维度，不可用时为 0。"""
        ...

    @property
    def model(self) -> str | None:
        """返回当前使用的模型名称，不可用时为空。"""
        ...

    @property
    def max_input_tokens(self) -> int:
        """返回单次输入允许的最大 token 数，不可用时为 0。"""
        ...

    @property
    def can_embed(self) -> bool:
        """返回当前嵌入器是否可执行向量化。"""
        ...

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """将输入文本序列转换为等序向量列表。

        Args: texts。
        """
        ...


@dataclass(frozen=True)
class EmbeddingSpace:
    """描述唯一嵌入空间的身份、模型名与维度。"""

    identity: str
    model: str
    dimensions: int


@runtime_checkable
class SnapshotEmbedder(Embedder, Protocol):
    """定义可提供调用空间快照证明的嵌入器协议。"""

    @property
    def space(self) -> EmbeddingSpace | None:
        """返回当前可用的嵌入空间信息。"""
        ...

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """执行批量向量化并返回含空间快照的结果。

        Args: texts。
        """
        ...


@dataclass(frozen=True)
class NullEmbedder:
    """表示嵌入服务不可用时的空实现。"""

    id: str = "none"
    dimensions: int = 0
    model: str | None = None
    max_input_tokens: int = 0
    can_embed: bool = False

    @property
    def space(self) -> EmbeddingSpace | None:
        """返回空的嵌入空间。"""
        return None

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """抛出嵌入不可用异常。Args: texts。"""
        del texts
        raise EmbeddingUnavailable("这套部署没有接嵌入档")

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """抛出嵌入不可用异常。Args: texts。"""
        del texts
        raise EmbeddingUnavailable("这套部署没有接嵌入档")

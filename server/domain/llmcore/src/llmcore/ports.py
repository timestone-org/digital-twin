"""定义对话与嵌入模型接入的核心协议、档位枚举与数据结构。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, Protocol, runtime_checkable

from langchain_core.language_models import BaseChatModel

from llmcore.embedding_snapshot import EmbeddingBatch

# 模型用途档位
ModelKind = Literal["chat", "vision", "summary"]

MODEL_KINDS: tuple[ModelKind, ...] = ("chat", "vision", "summary")  # 全部档位

DEFAULT_PROFILE = "default"  # 默认模型配置档标识


@dataclass(frozen=True)
class ModelChoice:
    """表示单次模型调用的档位、配置档与推理力度选择。"""

    # 调用用途档位
    kind: ModelKind = "chat"
    profile: str = DEFAULT_PROFILE
    # 推理档位；为空时使用默认配置
    effort: str | None = None


@dataclass(frozen=True)
class ModelProfile:
    """描述一路模型来源在能力面上的对外信息。"""

    id: str
    label: str
    # 是否可直接调用
    is_ready: bool
    has_vision: bool
    # 可选模型代号列表，首项为默认
    models: tuple[str, ...]
    # 可选推理档位列表
    efforts: tuple[str, ...]


class ModelSource(Protocol):
    """定义按模型选择异步获取对话模型实例的协议。"""

    async def __call__(self, choice: ModelChoice) -> BaseChatModel:
        """异步获取模型实例。Args: choice。"""
        ...


@runtime_checkable
class ModelAdapter(Protocol):
    """定义单路对话模型来源适配器协议。"""

    @property
    def id(self) -> str:
        """返回当前模型来源的标识。"""
        ...

    def supports(self, kind: ModelKind) -> bool:
        """判断当前来源是否支持指定模型档位。

        Args: kind。
        """
        ...

    async def build(self, choice: ModelChoice) -> BaseChatModel:
        """根据模型选择异步构造对话模型实例。

        Args: choice。
        """
        ...

    def profile(self) -> ModelProfile:
        """返回当前模型来源在能力面上的描述信息。"""
        ...


@runtime_checkable
class EmbeddingAdapter(Protocol):
    """定义文本向量嵌入适配器协议。"""

    @property
    def id(self) -> str:
        """返回当前嵌入来源的标识。"""
        ...

    @property
    def dimensions(self) -> int:
        """返回输出向量的维数。"""
        ...

    @property
    def is_ready(self) -> bool:
        """返回当前嵌入来源是否可用。"""
        ...

    @property
    def model(self) -> str | None:
        """返回当前使用的嵌入模型名称；未接入时返回 None。"""
        ...

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """将输入文本批量转换为与入参顺序一致的向量列表。

        Args: texts。
        """
        ...


@runtime_checkable
class SnapshotEmbeddingAdapter(EmbeddingAdapter, Protocol):
    """定义可返回实际向量空间标识的嵌入适配器协议。"""

    @property
    def identity(self) -> str | None:
        """返回当前向量空间标识；未就绪时返回 None。"""
        ...

    async def embed_batch(self, texts: Sequence[str]) -> EmbeddingBatch:
        """将输入文本批量转换为带向量空间标识的结果。Args: texts。"""
        ...

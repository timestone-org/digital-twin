"""文档切块扩展点协议、限制参数与块数据结构定义（ADR-0029、ADR-0033）。"""

from dataclasses import dataclass, field
from typing import Protocol, runtime_checkable

from knowledge_server.apps.knowledge.services.parsing import (
    Locator,
    ParsedDocument,
)

WINDOW_HEADROOM = 0.9  # 切块上限相对输入窗口的安全系数


@dataclass(frozen=True)
class ChunkLimits:
    """切块长度上下限与相邻重叠参数。"""

    max_tokens: int  # 单块最大 token 估算值
    min_tokens: int  # 单块最小 token 估算值
    overlap_chars: int  # 相邻块重叠字符数


def limits_for(
    max_input_tokens: int, min_tokens: int, overlap_chars: int
) -> ChunkLimits:
    """根据输入窗口上限计算切块长度与重叠参数。

    Args: max_input_tokens, min_tokens, overlap_chars。
    """
    ceiling = max(1, int(max_input_tokens * WINDOW_HEADROOM))
    return ChunkLimits(
        max_tokens=ceiling,
        min_tokens=max(0, min(min_tokens, ceiling // 2)),
        overlap_chars=max(0, min(overlap_chars, ceiling // 2)),
    )


@dataclass(frozen=True)
class Chunk:
    """单个文档切块及其定位与关联元数据。"""

    ordinal: int
    text: str
    heading_path: str = ""  # 所在标题路径文本
    locator: Locator = field(default_factory=Locator)
    token_count: int = 0  # 估算 token 数
    figure_refs: tuple[str, ...] = ()  # 正文关联的插图引用标识


def oversized(
    chunks: tuple[Chunk, ...], limits: ChunkLimits
) -> tuple[Chunk, ...]:
    """筛选超出切块上限长度的块。

    Args: chunks, limits。
    """
    return tuple(one for one in chunks if one.token_count > limits.max_tokens)


@runtime_checkable
class Chunker(Protocol):
    """文档切块器协议。"""

    @property
    def name(self) -> str:
        """返回切块器在注册表中的名称。"""
        ...

    def split(
        self, document: ParsedDocument, limits: ChunkLimits
    ) -> tuple[Chunk, ...]:
        """将解析结果切分为有序且满足长度上限的知识块序列。

        Args: document, limits。
        """
        ...

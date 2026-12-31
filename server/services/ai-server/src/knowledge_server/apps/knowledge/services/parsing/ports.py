"""文档解析层的对外数据结构与后端扩展协议定义。"""

from dataclasses import dataclass, field
from typing import Literal, Protocol, runtime_checkable

# 支持的文档块类型
BlockKind = Literal[
    "heading", "paragraph", "table_row", "list_item", "caption", "figure"
]

BLOCK_KINDS: tuple[BlockKind, ...] = (  # 支持的文档块类型集合
    "heading",
    "paragraph",
    "table_row",
    "list_item",
    "caption",
    "figure",
)


@dataclass(frozen=True)
class Locator:
    """文档块在原件中的位置标识。"""

    # 页码或幻灯片序号（从 1 起）
    page: int | None = None
    # 跨页时的结束页码
    page_end: int | None = None
    # 工作表名称
    sheet: str = ""
    # 表内行号（从 1 起）
    row: int | None = None
    # 标题路径（从外到内）
    path: tuple[str, ...] = ()

    def label(self) -> str:
        """格式化为可读的位置描述，空位置返回空串。"""
        parts: list[str] = []
        if self.sheet:
            parts.append(self.sheet)
        if self.page is not None:
            parts.append(f"第 {self._pages()} 页")
        if self.row is not None:
            parts.append(f"第 {self.row} 行")
        if self.path:
            parts.append(" > ".join(self.path))
        return " · ".join(parts)

    def _pages(self) -> str:
        """格式化单页或跨页页码范围。"""
        if self.page_end is None or self.page_end <= (self.page or 0):
            return str(self.page)
        return f"{self.page}–{self.page_end}"


@dataclass(frozen=True)
class Block:
    """文档解析产出的最小结构块。"""

    kind: BlockKind
    text: str
    # 标题层级或列表嵌套深度（从 1 起），其余块为 0
    level: int = 0
    locator: Locator = field(default_factory=Locator)
    # 关联图片在文档结果中的引用标识
    figure_ref: str = ""


@dataclass(frozen=True)
class Figure:
    """解析提取的插图或表格截图及其元数据。"""

    ref: str
    content: bytes
    media_type: str
    kind: Literal["image", "table"] = "image"
    page: int | None = None
    caption: str = ""
    # 归一化版面框坐标（0–1000 范围）
    bbox: tuple[int, int, int, int] | None = None


@dataclass(frozen=True)
class ParsedDocument:
    """原件解析后的统一文档结构。"""

    title: str
    blocks: tuple[Block, ...]
    # 是否因达到上限而截断
    is_truncated: bool = False
    # 解析提取的图片列表
    figures: tuple[Figure, ...] = ()


@dataclass(frozen=True)
class RawItem:
    """待解析原件的字节内容与元信息。"""

    filename: str
    media_type: str
    content: bytes


class UnsupportedRawItem(ValueError):
    """原件格式未被任何解析后端支持时抛出的异常。"""


class ExternalParseFailed(RuntimeError):
    """外部解析服务未能完成解析时抛出的异常。"""


@runtime_checkable
class ParserBackend(Protocol):
    """解析后端的能力声明协议。"""

    @property
    def name(self) -> str:
        """后端在注册表中的唯一名称。"""
        ...

    @property
    def suffixes(self) -> tuple[str, ...]:
        """支持的文件后缀列表（小写含点）。"""
        ...

    @property
    def media_types(self) -> tuple[str, ...]:
        """支持的媒体类型列表。"""
        ...


@runtime_checkable
class DocumentParser(ParserBackend, Protocol):
    """同步执行本地解析的后端协议。"""

    def parse(self, raw: RawItem) -> ParsedDocument:
        """将原件解析为保结构的文档对象。

        Args: raw。
        """
        ...


@runtime_checkable
class ExternalParserBackend(ParserBackend, Protocol):
    """异步调用远端服务的解析后端协议。"""

    async def parse_remote(
        self, raw: RawItem, timeout_s: float
    ) -> ParsedDocument:
        """在超时约束内通过外部服务解析原件。

        Args: raw, timeout_s。
        """
        ...

"""将 Markdown 文本解析为保留标题层级、列表与表格结构的块序列。"""

from dataclasses import dataclass, field

from markdown_it import MarkdownIt
from markdown_it.token import Token
from mdit_py_plugins.front_matter import front_matter_plugin

from knowledge_server.apps.knowledge.services.parsing.ports import (
    Block,
    BlockKind,
    Locator,
)
from knowledge_server.apps.knowledge.services.parsing.structure import (
    paired,
    path_of,
    pushed,
)

_TAG_LEVEL_AT = 1  # 标题标签中层级数字起始位置
_TITLED_SPAN = 3  # 标题或段落对应的连续节点跨度


def _reader() -> MarkdownIt:
    """创建支持表格与前置元数据的 Markdown 解析器。"""
    return MarkdownIt("commonmark").enable("table").use(front_matter_plugin)


def _inline_text(token: Token) -> str:
    """提取行内节点的纯文本内容。

    Args: token。
    """
    parts: list[str] = []
    for child in token.children or ():
        if child.type in ("text", "code_inline", "image"):
            parts.append(child.content)
        elif child.type in ("softbreak", "hardbreak"):
            parts.append(" ")
    return "".join(parts).strip()


@dataclass
class _Walk:
    """遍历解析节点时维护的结构状态。"""

    made: list[Block] = field(default_factory=list[Block])
    # 标题层级与文本栈
    stack: list[tuple[int, str]] = field(default_factory=list[tuple[int, str]])
    # 当前嵌套列表项序号（无序项为空串）
    items: list[str] = field(default_factory=list[str])
    # 已处理表格计数
    tables: int = 0


def _emit(walk: _Walk, kind: BlockKind, text: str, level: int = 0) -> None:
    """按当前标题路径记录一个结构块。

    Args: walk, kind, text, level。
    """
    walk.made.append(
        Block(
            kind=kind,
            text=text,
            level=level,
            locator=Locator(path=path_of(walk.stack)),
        )
    )


def _numbered(walk: _Walk, text: str) -> str:
    """在有序列表中为文本补充条目序号。

    Args: walk, text。
    """
    number = walk.items[-1] if walk.items else ""
    return f"{number}. {text}" if number else text


def _titled(walk: _Walk, tokens: list[Token], index: int) -> int:
    """处理标题、段落或列表项节点并返回下一位置。

    Args: walk, tokens, index。
    """
    body = _inline_text(tokens[index + 1]) if index + 1 < len(tokens) else ""
    if not body:
        return index + _TITLED_SPAN
    if tokens[index].type == "heading_open":
        level = int(tokens[index].tag[_TAG_LEVEL_AT:] or 1)
        walk.stack = pushed(walk.stack, level, body)
        _emit(walk, "heading", body, level)
    elif walk.items:
        _emit(walk, "list_item", _numbered(walk, body), len(walk.items))
    else:
        _emit(walk, "paragraph", body)
    return index + _TITLED_SPAN


def _table_row(
    walk: _Walk, header: list[str], cells: list[str], row: int
) -> None:
    """将单行表格内容记录为表格行块。

    Args: walk, header, cells, row。
    """
    text = paired(header, cells) if header else " | ".join(cells)
    if not text.strip():
        return
    walk.made.append(
        Block(
            kind="table_row",
            text=text,
            locator=Locator(
                sheet=f"表 {walk.tables}", row=row, path=path_of(walk.stack)
            ),
        )
    )


def _table(walk: _Walk, tokens: list[Token], index: int) -> int:
    """将表格节点转换为行块序列并返回闭合后位置。

    Args: walk, tokens, index。
    """
    walk.tables += 1
    header: list[str] = []
    cells: list[str] = []
    row = 0
    at = index + 1
    while at < len(tokens) and tokens[at].type != "table_close":
        if tokens[at].type == "inline":
            cells.append(_inline_text(tokens[at]))
        elif tokens[at].type == "tr_close":
            row += 1
            _table_row(walk, header, cells, row)
            header = header or cells
            cells = []
        at += 1
    return at + 1


def _step(walk: _Walk, tokens: list[Token], index: int) -> int:
    """处理单个节点并返回下一遍历位置。

    Args: walk, tokens, index。
    """
    kind = tokens[index].type
    if kind == "table_open":
        return _table(walk, tokens, index)
    if kind in ("heading_open", "paragraph_open"):
        return _titled(walk, tokens, index)
    if kind in ("fence", "code_block"):
        code = tokens[index].content.rstrip("\n")
        if code.strip():
            _emit(walk, "paragraph", code)
    elif kind == "list_item_open":
        walk.items.append(tokens[index].info)
    elif kind == "list_item_close" and walk.items:
        walk.items.pop()
    return index + 1


def markdown_blocks(text: str, limit: int) -> list[Block]:
    """将 Markdown 文本解析为保结构的块序列。

    Args: text, limit（最大块数）。
    """
    tokens = _reader().parse(text)
    walk = _Walk()
    index = 0
    while index < len(tokens) and len(walk.made) < limit:
        index = _step(walk, tokens, index)
    return walk.made[:limit]

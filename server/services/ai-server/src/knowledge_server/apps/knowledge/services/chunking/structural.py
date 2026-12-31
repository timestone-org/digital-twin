"""提供按标题层级与长度预算聚合文档块的结构化切分器。"""

from dataclasses import dataclass, replace

from knowledge_server.apps.knowledge.models.chunk import HEADING_MAX_LENGTH
from knowledge_server.apps.knowledge.services.chunking.ports import (
    Chunk,
    ChunkLimits,
)
from knowledge_server.apps.knowledge.services.chunking.sentences import (
    fitting_chars,
    sized_pieces,
)
from knowledge_server.apps.knowledge.services.chunking.tokens import estimated
from knowledge_server.apps.knowledge.services.parsing import (
    Block,
    Locator,
    ParsedDocument,
)

_FRAME_SEPARATORS = 2  # 标题与重叠文本预留换行计数


def path_label(locator: Locator) -> str:
    """将定位信息的标题路径格式化为受长度限制的标签。

    Args: locator。
    """
    return " > ".join(locator.path)[:HEADING_MAX_LENGTH]


def bounded_heading(
    path: tuple[str, ...], max_tokens: int | None = None
) -> str:
    """将标题路径格式化并截断至长度与 token 预算以内。

    Args: path, max_tokens。
    """
    raw = " > ".join(path)[:HEADING_MAX_LENGTH]
    if not raw or max_tokens is None:
        return raw
    heading_budget = max(0, max_tokens // 2 - _FRAME_SEPARATORS)
    if heading_budget <= 0:
        return ""
    if estimated(raw) <= heading_budget:
        return raw
    trimmed = raw[: fitting_chars(raw, heading_budget)]
    while trimmed and estimated(trimmed) > heading_budget:
        trimmed = trimmed[:-1]
    return trimmed


def sized_blocks(blocks: tuple[Block, ...], max_tokens: int) -> list[Block]:
    """过滤空块并将超限文本块拆分为符合预算的块序列。

    Args: blocks, max_tokens。
    """
    made: list[Block] = []
    for block in blocks:
        if not block.text.strip():
            continue
        heading = bounded_heading(block.locator.path, max_tokens)
        reserved = (estimated(heading) + _FRAME_SEPARATORS) if heading else 0
        budget = max(1, max_tokens - reserved)
        if estimated(block.text) <= budget:
            made.append(block)
            continue
        made.extend(
            replace(block, text=one) for one in sized_pieces(block.text, budget)
        )
    return made


@dataclass(frozen=True)
class StructuralChunker:
    """按标题结构与长度上下限切分文档的切分器。"""

    name: str = "structural"

    def split(
        self, document: ParsedDocument, limits: ChunkLimits
    ) -> tuple[Chunk, ...]:
        """按标题边界与容量预算将文档切分为检索块序列。

        Args: document, limits。
        """
        made: list[Chunk] = []
        pending: list[Block] = []
        carry = ""
        tokens = 0
        room = max(1, limits.max_tokens - limits.overlap_chars)
        for block in sized_blocks(document.blocks, room):
            cost = estimated(block.text) + 1
            if pending and _cuts_here(pending[-1], block, tokens, cost, limits):
                flushed = _flushed(pending, carry, len(made), room)
                if flushed is not None:
                    made.append(flushed)
                carry = (
                    _carried(pending, limits.overlap_chars)
                    if _same_section(pending[-1], block)
                    else ""
                )
                pending, tokens = [], estimated(carry)
            if not pending:
                heading = bounded_heading(block.locator.path, room)
                if heading:
                    tokens += estimated(heading) + _FRAME_SEPARATORS
            pending.append(block)
            tokens += cost
        if pending:
            flushed = _flushed(pending, carry, len(made), room)
            if flushed is not None:
                made.append(flushed)
        return tuple(made)


def _same_section(previous: Block, current: Block) -> bool:
    """判断两个文档块是否属于同一章节。

    Args: previous, current。
    """
    return (
        current.kind != "heading"
        and current.locator.path == previous.locator.path
    )


def _cuts_here(
    previous: Block,
    current: Block,
    tokens: int,
    cost: int,
    limits: ChunkLimits,
) -> bool:
    """判断相邻两个文档块之间是否应执行切分。

    Args: previous, current, tokens, cost, limits。
    """
    if tokens + cost > limits.max_tokens:
        return True
    if _same_section(previous, current):
        return False
    return tokens >= limits.min_tokens


def _common_path(rows: list[Block]) -> tuple[str, ...]:
    """计算多个文档块的公共标题路径。

    Args: rows。
    """
    paths = [one.locator.path for one in rows]
    kept: list[str] = []
    for at in range(min(len(one) for one in paths)):
        step = paths[0][at]
        if any(one[at] != step for one in paths):
            break
        kept.append(step)
    return tuple(kept)


def _carried(rows: list[Block], overlap: int) -> str:
    """从前一组块末尾提取用于下一块衔接的重叠文本。

    Args: rows, overlap。
    """
    if overlap <= 0 or not rows:
        return ""
    tail = "\n".join(one.text for one in rows)[-overlap:]
    for at, one in enumerate(tail):
        if one in "\n。！？；!?;":
            return tail[at + 1 :].strip()
    return tail.strip()


def _flushed(
    rows: list[Block], carry: str, start: int, max_tokens: int
) -> Chunk | None:
    """将一组文档块与衔接文本合并为单个检索块。

    Args: rows, carry, start, max_tokens。
    """
    path = _common_path(rows)
    heading = bounded_heading(path, max_tokens)
    body = "\n".join(
        one.text for one in _without_echo(rows, path) if one.text.strip()
    )
    core = f"{carry}\n{body}" if carry and body else (carry or body)
    text = f"{heading}\n{core}" if heading and core else (heading or core)
    if not text.strip():
        return None
    return Chunk(
        ordinal=start,
        text=text,
        heading_path=heading,
        locator=replace(rows[0].locator, path=path, page_end=_last_page(rows)),
        token_count=estimated(text),
        figure_refs=_figure_refs(rows),
    )


def _without_echo(rows: list[Block], path: tuple[str, ...]) -> list[Block]:
    """移除正文开头与公共标题路径末尾重复的标题块。

    Args: rows, path。
    """
    if not rows or not path or rows[0].kind != "heading":
        return rows
    return rows[1:] if rows[0].text.strip() == path[-1] else rows


def _figure_refs(rows: list[Block]) -> tuple[str, ...]:
    """按出现顺序提取一组块中去重后的图片引用。

    Args: rows。
    """
    seen: list[str] = []
    for one in rows:
        if one.figure_ref and one.figure_ref not in seen:
            seen.append(one.figure_ref)
    return tuple(seen)


def _last_page(rows: list[Block]) -> int | None:
    """获取一组块中最后一个有效页码。

    Args: rows。
    """
    for one in reversed(rows):
        if one.locator.page is not None:
            return one.locator.page
    return None

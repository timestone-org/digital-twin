"""Markdown、纯文本、HTML 与 JSON 文件的本地解析器。"""

import json
from dataclasses import dataclass
from html.parser import HTMLParser
from typing import cast

from knowledge_server.apps.knowledge.services.parsing.markdown import (
    markdown_blocks,
)
from knowledge_server.apps.knowledge.services.parsing.ports import (
    Block,
    Locator,
    ParsedDocument,
    RawItem,
)
from knowledge_server.apps.knowledge.services.parsing.structure import (
    path_of,
    pushed,
)

_HEADING_TAG_LENGTH = 2  # 标题标签名称长度
MAX_BLOCKS = 20_000  # 单文档最大解析块数
MAX_JSON_DEPTH = 8  # 结构化文本展开最大深度

_MARKDOWN_SUFFIXES = (".md", ".markdown")  # Markdown 文件后缀
_PLAIN_SUFFIXES = (".txt", ".text", ".log")  # 纯文本文件后缀
_HTML_SUFFIXES = (".html", ".htm")  # HTML 文件后缀
_JSON_SUFFIXES = (".json",)  # JSON 文件后缀


def _is_heading_tag(tag: str) -> bool:
    """判断标签名是否为标题标签。

    Args: tag。
    """
    return (
        len(tag) == _HEADING_TAG_LENGTH and tag[0] == "h" and tag[1].isdigit()
    )


class _TextOnly(HTMLParser):
    """提取 HTML 文本与标题层级，忽略脚本、样式与无关属性。"""

    def __init__(self) -> None:
        """初始化 HTML 文本提取状态。"""
        super().__init__(convert_charrefs=True)
        self.rows: list[tuple[int, str]] = []
        self._level = 0
        self._skipping = False

    def handle_starttag(
        self,
        tag: str,
        attrs: list[tuple[str, str | None]],  # noqa: ARG002  # 回调接口要求
    ) -> None:
        """记录标题层级并跳过脚本或样式内容。

        Args: tag, attrs。
        """
        if tag in ("script", "style"):
            self._skipping = True
        if _is_heading_tag(tag):
            self._level = int(tag[1])

    def handle_endtag(self, tag: str) -> None:
        """结束标题层级或脚本样式跳过状态。Args: tag。"""
        if tag in ("script", "style"):
            self._skipping = False
        if _is_heading_tag(tag):
            self._level = 0

    def handle_data(self, data: str) -> None:
        """收集非跳过区域内的有效文本。Args: data。"""
        text = data.strip()
        if text and not self._skipping:
            self.rows.append((self._level, text))


def _decoded(raw: RawItem) -> str:
    """将原件字节解码为文本。

    Args: raw。
    """
    return raw.content.decode("utf-8", "replace")


def _plain_blocks(text: str) -> list[Block]:
    """按行提取纯文本段落块。

    Args: text。
    """
    made: list[Block] = []
    for line in text.splitlines():
        if len(made) >= MAX_BLOCKS:
            break
        body = line.strip()
        if body:
            made.append(Block(kind="paragraph", text=body))
    return made


def _html_blocks(text: str) -> list[Block]:
    """提取 HTML 文档中的标题与段落块。

    Args: text。
    """
    reader = _TextOnly()
    reader.feed(text)
    stack: list[tuple[int, str]] = []
    made: list[Block] = []
    for level, body in reader.rows[:MAX_BLOCKS]:
        if level > 0:
            stack = pushed(stack, level, body)
        made.append(
            Block(
                kind="heading" if level > 0 else "paragraph",
                text=body,
                level=level,
                locator=Locator(path=path_of(stack)),
            )
        )
    return made


def _json_rows(node: object, path: tuple[str, ...], out: list[Block]) -> None:
    """将 JSON 节点展平为带路径的段落块。

    Args: node, path, out。
    """
    if len(out) >= MAX_BLOCKS or len(path) > MAX_JSON_DEPTH:
        return
    if isinstance(node, dict):
        for key, value in cast("dict[object, object]", node).items():
            _json_rows(value, (*path, str(key)), out)
        return
    if isinstance(node, list):
        for index, value in enumerate(cast("list[object]", node)):
            _json_rows(value, (*path, str(index)), out)
        return
    out.append(
        Block(
            kind="paragraph",
            text=f"{'.'.join(path)} = {node}",
            locator=Locator(path=path),
        )
    )


def _json_blocks(text: str) -> list[Block]:
    """解析 JSON 文本并生成带路径的块序列，无效时按纯文本处理。

    Args: text。
    """
    try:
        tree: object = json.loads(text)
    except ValueError:
        return _plain_blocks(text)
    made: list[Block] = []
    _json_rows(tree, (), made)
    return made


def _blocks_for(filename: str, text: str) -> list[Block]:
    """根据文件名后缀选择对应文本解析方式。

    Args: filename, text。
    """
    lowered = filename.lower()
    if lowered.endswith(_HTML_SUFFIXES):
        return _html_blocks(text)
    if lowered.endswith(_JSON_SUFFIXES):
        return _json_blocks(text)
    if lowered.endswith(_MARKDOWN_SUFFIXES):
        return markdown_blocks(text, MAX_BLOCKS)
    return _plain_blocks(text)


@dataclass(frozen=True)
class TextParser:
    """支持 Markdown、纯文本、HTML 与 JSON 的本地解析器。"""

    name: str = "text"
    suffixes: tuple[str, ...] = (
        *_MARKDOWN_SUFFIXES,
        *_PLAIN_SUFFIXES,
        *_HTML_SUFFIXES,
        *_JSON_SUFFIXES,
    )
    media_types: tuple[str, ...] = (
        "text/plain",
        "text/markdown",
        "text/html",
        "application/json",
    )

    def parse(self, raw: RawItem) -> ParsedDocument:
        """按文件后缀解析原件为保结构的文档对象。

        Args: raw。
        """
        made = _blocks_for(raw.filename, _decoded(raw))
        return ParsedDocument(
            title=raw.filename,
            blocks=tuple(made),
            is_truncated=len(made) >= MAX_BLOCKS,
        )

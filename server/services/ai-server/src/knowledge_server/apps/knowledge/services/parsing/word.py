"""Word 文档（.docx）解析器，提取正文、表格、插图、页眉页脚与文本框。"""

import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from io import BytesIO
from typing import cast

from docx import Document
from docx.document import Document as DocxDocument
from docx.oxml.ns import qn
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph

from knowledge_server.apps.knowledge.services.parsing.ooxml_guard import (
    is_safe_figure_media_type,
    verify_ooxml_archive,
)
from knowledge_server.apps.knowledge.services.parsing.ports import (
    Block,
    Figure,
    Locator,
    ParsedDocument,
    RawItem,
)
from knowledge_server.apps.knowledge.services.parsing.structure import (
    cell_text,
    paired,
    path_of,
    pushed,
)

MAX_BLOCKS = 20_000  # 单文档最大解析块数
MAX_FIGURES = 500  # 单文档最大提取图片数
NO_CAPTION = "（图，无图注）"  # 无图注插图的占位文本
_CAPTION_HEAD = re.compile(  # 图注或表注段落开头匹配规则
    r"^(图|表|附图|Figure|Fig\.?|Table)\s*[0-9０-９一二三四五六七八九十]"
)

_DOCX_SUFFIXES = (".docx",)  # 支持的 Word 文档后缀
_LIST_STYLES = (  # 列表项样式名前缀集合
    "List Paragraph",
    "List Bullet",
    "List Number",
    "列表段落",
    "列表项目符号",
    "列表编号",
)


def _heading_level(style_name: str) -> int:
    """根据样式名判断标题层级，非标题返回 0。

    Args: style_name。
    """
    for prefix in ("Heading ", "标题 ", "标题"):
        if style_name.startswith(prefix):
            tail = style_name[len(prefix) :].strip()
            if tail.isdigit():
                return int(tail)
    return 0


def _style_name(paragraph: Paragraph) -> str:
    """获取段落样式名，未设置时返回空串。

    Args: paragraph。
    """
    style = paragraph.style
    return "" if style is None else (style.name or "")


def _list_level(style_name: str) -> int:
    """根据样式名判断列表项嵌套深度，非列表返回 0。

    Args: style_name。
    """
    if not style_name.startswith(_LIST_STYLES):
        return 0
    tail = style_name[-1]
    return int(tail) if tail.isdigit() and tail != "0" else 1


def _merged(pairs: list[tuple[str, int]]) -> list[str]:
    """合并横向跨列单元格并规范化文本。

    Args: pairs（单元格文本与跨列数）。
    """
    out: list[str] = []
    skip = 0
    for text, span in pairs:
        if skip > 0:
            skip -= 1
            continue
        out.append(cell_text(text))
        skip = max(0, span - 1)
    return out


@dataclass
class _Walk:
    """遍历文档内容时维护的结构与图片状态。"""

    made: list[Block] = field(default_factory=list[Block])
    # 标题层级与文本栈
    stack: list[tuple[int, str]] = field(default_factory=list[tuple[int, str]])
    # 已处理表格计数
    tables: int = 0
    # 已收集图片列表
    figures: list[Figure] = field(default_factory=list[Figure])
    # 图片关系标识到输出引用的映射
    refs: dict[str, str] = field(default_factory=dict[str, str])


def _body_items(document: DocxDocument) -> list[CT_P | CT_Tbl]:
    """按文档顺序提取正文中的段落与表格节点。

    Args: document。
    """
    raw = cast(
        list[object],
        document.element.body.inner_content_elements,  # pyright: ignore[reportUnknownMemberType]  # 第三方库缺少成员类型标注
    )
    return [one for one in raw if isinstance(one, CT_P | CT_Tbl)]


def _embedded(element: CT_P) -> list[str]:
    """提取段落内嵌入图片的关系标识列表。

    Args: element。
    """
    found = cast(list[object], element.xpath(".//a:blip/@r:embed"))
    return [one for one in found if isinstance(one, str) and one]


def _caption_at(
    document: DocxDocument, elements: Sequence[CT_P | CT_Tbl], index: int
) -> str:
    """读取紧邻下一段的图注或表注文本，不匹配时返回空串。

    Args: document, elements, index。
    """
    nxt = elements[index + 1] if index + 1 < len(elements) else None
    if not isinstance(nxt, CT_P):
        return ""
    text = Paragraph(nxt, document).text.strip()
    return text if _CAPTION_HEAD.match(text) else ""


def _figure_into(
    walk: _Walk, document: DocxDocument, rid: str, caption: str
) -> None:
    """收集去重后的嵌入图片并记录对应图片块。

    Args: walk, document, rid, caption。
    """
    ref = walk.refs.get(rid, "")
    if not ref:
        if len(walk.figures) >= MAX_FIGURES:
            return
        part = document.part.related_parts.get(rid)
        blob = bytes(part.blob) if part is not None else b""
        media = str(part.content_type) if part is not None else ""
        if not blob or not is_safe_figure_media_type(media):
            return
        ref = f"docx-{len(walk.figures) + 1}"
        walk.refs[rid] = ref
        walk.figures.append(
            Figure(ref=ref, content=blob, media_type=media, caption=caption)
        )
    walk.made.append(
        Block(
            kind="figure",
            text=caption or NO_CAPTION,
            locator=Locator(path=path_of(walk.stack)),
            figure_ref=ref,
        )
    )


def _paragraph_into(
    walk: _Walk,
    document: DocxDocument,
    element: CT_P,
    caption: str,
) -> None:
    """记录段落文本块并收集段内嵌入图片。

    Args: walk, document, element, caption。
    """
    paragraph = Paragraph(element, document)
    _text_into(walk, paragraph)
    for rid in _embedded(element):
        _figure_into(walk, document, rid, caption)


def _text_into(walk: _Walk, paragraph: Paragraph) -> None:
    """将非空段落记录为标题、列表项或正文块。

    Args: walk, paragraph。
    """
    text = paragraph.text.strip()
    if not text:
        return
    name = _style_name(paragraph)
    level = _heading_level(name)
    if level > 0:
        walk.stack = pushed(walk.stack, level, text)
        walk.made.append(
            Block(
                kind="heading",
                text=text,
                level=level,
                locator=Locator(path=path_of(walk.stack)),
            )
        )
        return
    depth = _list_level(name)
    walk.made.append(
        Block(
            kind="list_item" if depth > 0 else "paragraph",
            text=text,
            level=depth,
            locator=Locator(path=path_of(walk.stack)),
        )
    )


def _table_into(walk: _Walk, table: Table) -> None:
    """将表格转换为关联表头的行块序列。

    Args: walk, table。
    """
    walk.tables += 1
    path = path_of(walk.stack)
    header: list[str] = []
    for index, row in enumerate(table.rows, start=1):
        if len(walk.made) >= MAX_BLOCKS:
            return
        cells = _merged([(one.text, one.grid_span) for one in row.cells])
        if not any(cells):
            continue
        walk.made.append(
            Block(
                kind="table_row",
                text=paired(header, cells) if header else " | ".join(cells),
                locator=Locator(
                    sheet=f"表 {walk.tables}", row=index, path=path
                ),
            )
        )
        header = header or cells


def _part_text(paragraphs: list[Paragraph]) -> str:
    """拼接页眉或页脚中的非空段落文本。

    Args: paragraphs。
    """
    return "\n".join(one.text.strip() for one in paragraphs if one.text.strip())


def _section_blocks(document: DocxDocument) -> list[Block]:
    """提取各节独立的页眉与页脚说明块。

    Args: document。
    """
    made: list[Block] = []
    for index, section in enumerate(document.sections, start=1):
        for label, part in (
            ("页眉", section.header),
            ("页脚", section.footer),
        ):
            if part.is_linked_to_previous:
                continue
            text = _part_text(list(part.paragraphs))
            if text:
                made.append(
                    Block(
                        kind="caption",
                        text=text,
                        locator=Locator(sheet=label, row=index),
                    )
                )
    return made


def _textbox_texts(document: DocxDocument) -> list[str]:
    """提取文档中去重后的文本框内容。

    Args: document。
    """
    seen: list[str] = []
    for box in document.element.xpath(".//w:txbxContent"):
        for para in box.iter(qn("w:p")):
            text = "".join(
                str(node.text or "") for node in para.iter(qn("w:t"))
            ).strip()
            if text and text not in seen:
                seen.append(text)
    return seen


def _textbox_blocks(document: DocxDocument, made_so_far: int) -> list[Block]:
    """将文本框内容转换为段落块序列。

    Args: document, made_so_far。
    """
    made: list[Block] = []
    for index, text in enumerate(_textbox_texts(document), start=1):
        if made_so_far + len(made) >= MAX_BLOCKS:
            break
        made.append(
            Block(
                kind="paragraph",
                text=text,
                locator=Locator(sheet="文本框", row=index),
            )
        )
    return made


@dataclass(frozen=True)
class DocxParser:
    """Word 文档本地解析器。"""

    name: str = "docx"
    suffixes: tuple[str, ...] = _DOCX_SUFFIXES
    media_types: tuple[str, ...] = (
        "application/vnd.openxmlformats-officedocument"
        ".wordprocessingml.document",
    )

    def parse(self, raw: RawItem) -> ParsedDocument:
        """校验并解析文档的页眉页脚、正文、表格、插图与文本框。

        Args: raw。
        """
        verify_ooxml_archive(raw.content)
        document = Document(BytesIO(raw.content))
        walk = _Walk()
        walk.made.extend(_section_blocks(document))
        elements = _body_items(document)
        taken = -1
        for index, element in enumerate(elements):
            if len(walk.made) >= MAX_BLOCKS:
                break
            if not isinstance(element, CT_P):
                _table_into(walk, Table(element, document))
                continue
            if index == taken:
                continue
            caption = _caption_at(document, elements, index)
            if caption and _embedded(element):
                taken = index + 1
            _paragraph_into(walk, document, element, caption)
        walk.made.extend(_textbox_blocks(document, len(walk.made)))
        made = walk.made[:MAX_BLOCKS]
        return ParsedDocument(
            title=raw.filename,
            blocks=tuple(made),
            is_truncated=len(made) >= MAX_BLOCKS,
            figures=tuple(walk.figures),
        )

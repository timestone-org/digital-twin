"""工作簿与演示文稿的本地纯文本结构解析器。"""

from dataclasses import dataclass
from io import BytesIO
from typing import cast

from openpyxl import load_workbook
from openpyxl.worksheet.worksheet import Worksheet
from pptx import Presentation
from pptx.shapes.autoshape import Shape
from pptx.slide import Slide

from knowledge_server.apps.knowledge.services.parsing.ooxml_guard import (
    verify_ooxml_archive,
)
from knowledge_server.apps.knowledge.services.parsing.ports import (
    Block,
    Locator,
    ParsedDocument,
    RawItem,
)
from knowledge_server.apps.knowledge.services.parsing.structure import (
    cell_text,
    paired,
)

MAX_BLOCKS = 20_000  # 单文档最大解析块数

_XLSX_SUFFIXES = (".xlsx", ".xlsm")  # 支持的工作簿文件后缀
_PPTX_SUFFIXES = (".pptx",)  # 支持的演示文稿文件后缀


@dataclass(frozen=True)
class XlsxParser:
    """按工作表与行提取工作簿文本，并将表头关联至各数据行。"""

    name: str = "xlsx"
    suffixes: tuple[str, ...] = _XLSX_SUFFIXES
    media_types: tuple[str, ...] = (
        "application/vnd.openxmlformats-officedocument" ".spreadsheetml.sheet",
    )

    def parse(self, raw: RawItem) -> ParsedDocument:
        """校验并解析工作簿中的全部工作表。

        Args: raw。
        """
        verify_ooxml_archive(raw.content)
        book = load_workbook(
            BytesIO(raw.content), data_only=True, read_only=True
        )
        made: list[Block] = []
        try:
            for sheet in book.worksheets:
                made.extend(_sheet_blocks(sheet, len(made)))
                if len(made) >= MAX_BLOCKS:
                    break
        finally:
            book.close()
        return ParsedDocument(
            title=raw.filename,
            blocks=tuple(made),
            is_truncated=len(made) >= MAX_BLOCKS,
        )


def _sheet_blocks(sheet: Worksheet, made_so_far: int) -> list[Block]:
    """将单个工作表转换为标题块与数据行块。

    Args: sheet, made_so_far。
    """
    title = str(sheet.title)
    header: list[str] = []
    made: list[Block] = []
    for row_index, row in enumerate(sheet.iter_rows(values_only=True), 1):
        if made_so_far + len(made) >= MAX_BLOCKS:
            break
        cells = [cell_text(one) for one in row]
        if not any(cells):
            continue
        if not header:
            header = cells
            made.append(
                Block(
                    kind="heading",
                    text=" | ".join(cells),
                    level=1,
                    locator=Locator(sheet=title, row=row_index),
                )
            )
            continue
        made.append(
            Block(
                kind="table_row",
                text=paired(header, cells),
                locator=Locator(sheet=title, row=row_index, path=(title,)),
            )
        )
    return made


@dataclass(frozen=True)
class PptxParser:
    """按幻灯片页序提取演示文稿文本与页码定位。"""

    name: str = "pptx"
    suffixes: tuple[str, ...] = _PPTX_SUFFIXES
    media_types: tuple[str, ...] = (
        "application/vnd.openxmlformats-officedocument"
        ".presentationml.presentation",
    )

    def parse(self, raw: RawItem) -> ParsedDocument:
        """校验并解析演示文稿中的全部幻灯片。

        Args: raw。
        """
        verify_ooxml_archive(raw.content)
        deck = Presentation(BytesIO(raw.content))
        made: list[Block] = []
        for page, slide in enumerate(deck.slides, start=1):
            made.extend(_slide_blocks(slide, page, len(made)))
            if len(made) >= MAX_BLOCKS:
                break
        return ParsedDocument(
            title=raw.filename,
            blocks=tuple(made),
            is_truncated=len(made) >= MAX_BLOCKS,
        )


def _slide_blocks(slide: Slide, page: int, made_so_far: int) -> list[Block]:
    """提取单页幻灯片中的标题与段落文本块。

    Args: slide, page, made_so_far。
    """
    made: list[Block] = []
    heading = ""
    for shape in slide.shapes:
        if made_so_far + len(made) >= MAX_BLOCKS:
            break
        if not shape.has_text_frame:
            continue
        text = cast("Shape", shape).text_frame.text.strip()
        if not text:
            continue
        if not heading:
            heading = text
            made.append(
                Block(
                    kind="heading",
                    text=text,
                    level=1,
                    locator=Locator(page=page, path=(text,)),
                )
            )
            continue
        made.append(
            Block(
                kind="paragraph",
                text=text,
                locator=Locator(page=page, path=(heading,)),
            )
        )
    return made

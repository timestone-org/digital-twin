"""Word 纸张、页眉页脚、水印及分级目录设置。"""

import re
from collections.abc import Sequence
from xml.sax.saxutils import escape

from docx.document import Document
from docx.enum.section import WD_ORIENT
from docx.shared import Cm
from docx.text.paragraph import Paragraph

from platform_server.apps.report.schemas.document import PageSettings
from platform_server.apps.report.services.ooxml import (
    append_xml,
    sanitize_xml_text,
)
from platform_server.apps.report.services.typography import apply_typography
from platform_server.apps.report.services.watermark import watermark_xml

# WordprocessingML 命名空间
_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
# 页眉页脚占位符匹配模式
_HEADER_TOKEN = re.compile(r"\{\{\s*(page|total_pages|period)\s*\}\}")

_PAPERS = {  # 预设纸张尺寸（厘米）
    "A4": (21.0, 29.7),
    "A3": (29.7, 42.0),
    "Letter": (21.59, 27.94),
    "Legal": (21.59, 35.56),
}


def _append_field(
    paragraph: Paragraph, instruction: str, fallback: str
) -> None:
    """写入动态域及默认文本。Args: paragraph, instruction, fallback。"""
    append_xml(
        paragraph.add_run(),
        f'<w:fldChar xmlns:w="{_W_NS}" w:fldCharType="begin"/>',
    )
    append_xml(
        paragraph.add_run(),
        f'<w:instrText xmlns:w="{_W_NS}" xml:space="preserve">'
        f" {escape(sanitize_xml_text(instruction))} </w:instrText>",
    )
    append_xml(
        paragraph.add_run(),
        f'<w:fldChar xmlns:w="{_W_NS}" w:fldCharType="separate"/>',
    )
    paragraph.add_run(sanitize_xml_text(fallback))
    append_xml(
        paragraph.add_run(),
        f'<w:fldChar xmlns:w="{_W_NS}" w:fldCharType="end"/>',
    )


def _write_header_footer(
    paragraph: Paragraph, template: str, period: str
) -> None:
    """写入页眉或页脚文本并展开页码与报告期占位。

    Args: paragraph, template, period。
    """
    paragraph.text = ""
    safe_template = sanitize_xml_text(template)
    safe_period = sanitize_xml_text(period)
    if not safe_template:
        return
    cursor = 0
    for match in _HEADER_TOKEN.finditer(safe_template):
        if match.start() > cursor:
            paragraph.add_run(safe_template[cursor : match.start()])
        placeholder = match.group(1)
        if placeholder == "page":
            _append_field(paragraph, "PAGE", "1")
        elif placeholder == "total_pages":
            _append_field(paragraph, "NUMPAGES", "1")
        elif placeholder == "period":
            paragraph.add_run(safe_period)
        cursor = match.end()
    if cursor < len(safe_template):
        paragraph.add_run(safe_template[cursor:])


def apply_page(
    document: Document, page: PageSettings, *, period: str = ""
) -> None:
    """设置纸张、页眉页脚、水印和正文默认样式。Args: document, page, period。"""
    section = document.sections[0]
    width, height = _PAPERS.get(page.size, (page.width_cm, page.height_cm))
    if page.orientation == "landscape":
        width, height = max(width, height), min(width, height)
        section.orientation = WD_ORIENT.LANDSCAPE
    elif page.size != "custom":
        width, height = min(width, height), max(width, height)
        section.orientation = WD_ORIENT.PORTRAIT
    if (
        page.margins_cm.left + page.margins_cm.right >= width
        or page.margins_cm.top + page.margins_cm.bottom >= height
    ):
        raise ValueError("页边距超过纸张可用范围")
    section.page_width, section.page_height = Cm(width), Cm(height)
    for side in ("top", "bottom", "left", "right"):
        setattr(section, f"{side}_margin", Cm(getattr(page.margins_cm, side)))
    _write_header_footer(section.header.paragraphs[0], page.header, period)
    _write_header_footer(section.footer.paragraphs[0], page.footer, period)
    apply_typography(document, page)
    if page.watermark and page.watermark.text:
        _watermark(document, page)


def _watermark(document: Document, page: PageSettings) -> None:
    """向文档页眉写入水印。Args: document, page。"""
    watermark = page.watermark
    if watermark is None:
        return
    append_xml(
        document.sections[0].header.paragraphs[0].add_run(),
        watermark_xml(watermark, font_family=page.font_family),
    )


def add_toc(
    document: Document, headings: Sequence[tuple[int, str]] | Sequence[str]
) -> None:
    """向文档写入支持自动更新的分级目录。Args: document, headings。"""
    entries: list[tuple[int, str]] = [
        (item if isinstance(item, tuple) else (1, item)) for item in headings
    ]
    visible = [
        (level, safe)
        for level, text in entries
        if (safe := sanitize_xml_text(text)).strip()
    ]
    if not visible:
        return
    document.add_paragraph("目录", style="Caption")
    instruction = escape('TOC \\o "1-3" \\h \\z \\u')
    first = document.add_paragraph()
    append_xml(
        first.add_run(),
        f'<w:fldChar xmlns:w="{_W_NS}" w:fldCharType="begin"/>',
    )
    append_xml(
        first.add_run(),
        f'<w:instrText xmlns:w="{_W_NS}" xml:space="preserve">'
        f"{instruction}</w:instrText>",
    )
    append_xml(
        first.add_run(),
        f'<w:fldChar xmlns:w="{_W_NS}" w:fldCharType="separate"/>',
    )
    paragraph = first
    for index, (level, text) in enumerate(visible):
        paragraph = first if index == 0 else document.add_paragraph()
        clamped_level = max(1, min(3, level))
        paragraph.paragraph_format.left_indent = Cm((clamped_level - 1) * 0.55)
        paragraph.paragraph_format.space_after = Cm(0.08)
        run = paragraph.add_run(text)
        if clamped_level == 1:
            run.bold = True
    append_xml(
        paragraph.add_run(),
        f'<w:fldChar xmlns:w="{_W_NS}" w:fldCharType="end"/>',
    )
    append_xml(
        document.settings,
        '<w:updateFields xmlns:w="http://schemas.openxmlformats.org/'
        'wordprocessingml/2006/main" w:val="true"/>',
    )

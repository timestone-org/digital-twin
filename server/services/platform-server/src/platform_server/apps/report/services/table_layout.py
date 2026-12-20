"""提供报告表格的列宽分配、边框样式、单元格排版与跨页控制能力。"""

import math
import re
from collections.abc import Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from typing import Protocol, cast

from docx.document import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING
from docx.oxml import parse_xml
from docx.oxml.ns import qn
from docx.shared import Emu, Pt, RGBColor
from docx.table import Table
from docx.text.paragraph import Paragraph

from platform_server.apps.report.services.chart_theme import (
    TABLE_BORDER_COLOR,
    TABLE_HEAD_COLOR,
    TABLE_ZEBRA_COLOR,
)
from platform_server.apps.report.services.ooxml import (
    XmlElement,
    append_property,
    remove_property,
)
from platform_server.apps.report.services.typography import set_font_size

# WordprocessingML XML 命名空间
_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_EMU_PER_DXA = 635  # 每 DXA 对应的 EMU 数
_MIN_COL_RATIO = 0.08  # 单列最小宽度比例
_MAX_COL_RATIO = 0.45  # 单列最大宽度比例
_WIDE_TABLE_COLS = 7  # 宽表列数阈值
_ULTRA_WIDE_TABLE_COLS = 10  # 超宽表列数阈值
_SAMPLE_LIMIT = 120  # 列宽估算采样行数上限
_ASCII_MAX = 127  # ASCII 字符编码上界


@dataclass(frozen=True)
class CellStyleOverride:
    """表格单元格的显式视觉样式覆盖配置。"""

    background: str | None = None
    color: str | None = None
    align_h: str | None = None
    align_v: str | None = None
    is_header: bool = False


@dataclass(frozen=True)
class TableFormatOptions:
    """表格版式与列宽覆写配置选项。"""

    has_header: bool = True
    header_rows: int = 1
    column_ratios: Sequence[float] | None = None
    available_width_emu: int | None = None
    cell_styles: Mapping[tuple[int, int], CellStyleOverride] | None = None
    is_static: bool = False


class Cell(Protocol):
    """表格单元格排版读写接口协议。"""

    @property
    def text(self) -> str:
        """获取单元格纯文本内容。"""
        ...

    @property
    def paragraphs(self) -> list[Paragraph]:
        """获取单元格内的段落列表。"""
        ...


class ParagraphSpacing(Protocol):
    """段落行距与段间距的最小读写接口协议。"""

    line_spacing: object
    line_spacing_rule: object
    space_before: object
    space_after: object


def visual_width(text: str) -> float:
    """估算字符串的排版视觉宽度。Args: text。"""
    total = 0.0
    for char in text:
        code = ord(char)
        if code > _ASCII_MAX:
            total += 2.0
        elif char in "ilI1.,:;|!":
            total += 0.65
        else:
            total += 1.0
    return total


def compute_column_weights(
    headers: Sequence[str],
    rows: Sequence[Sequence[str]],
    *,
    col_count: int | None = None,
) -> list[float]:
    """根据表头与数据内容计算归一化列宽比例。

    Args: headers, rows, col_count。
    """
    count = col_count if col_count is not None else len(headers)
    if count <= 0:
        return []
    if count == 1:
        return [1.0]
    sampled = rows[:_SAMPLE_LIMIT]
    raw_weights: list[float] = []
    for col in range(count):
        header_w = visual_width(headers[col]) if col < len(headers) else 4.0
        cell_widths = sorted(
            visual_width(row[col])
            for row in sampled
            if col < len(row) and row[col]
        )
        if cell_widths:
            p90_index = min(
                len(cell_widths) - 1, math.floor(len(cell_widths) * 0.9)
            )
            data_w = cell_widths[p90_index]
        else:
            data_w = header_w
        effective = max(4.0, header_w * 1.15, min(data_w, 42.0))
        raw_weights.append(effective)
    return normalize_ratios(raw_weights)


def normalize_ratios(weights: Sequence[float]) -> list[float]:
    """将列宽权重归一化并约束在合理范围内。Args: weights。"""
    count = len(weights)
    if count == 0:
        return []
    if count == 1:
        return [1.0]
    cleaned = [max(0.01, float(value)) for value in weights]
    total = sum(cleaned)
    ratios = [value / total for value in cleaned]
    min_bound = min(_MIN_COL_RATIO, 0.7 / count)
    max_bound = max(_MAX_COL_RATIO, 1.5 / count)
    clamped = [min(max_bound, max(min_bound, item)) for item in ratios]
    clamped_total = sum(clamped)
    return [item / clamped_total for item in clamped]


def _content_width_emu(document: Document, override: int | None) -> int:
    """计算表格可用的页面正文宽度。Args: document, override。"""
    if override is not None and override > 0:
        return override
    section = document.sections[0]
    return max(
        _EMU_PER_DXA * 1000,
        int(section.page_width or 0)
        - int(section.left_margin or 0)
        - int(section.right_margin or 0),
    )


def _apply_column_widths(
    table: Table, width_emu: int, ratios: Sequence[float]
) -> list[int]:
    """将计算后的列宽应用到表格及其列定义。Args: table, width_emu, ratios。"""
    col_count = len(table.columns)
    norm = (
        normalize_ratios(ratios)
        if len(ratios) == col_count
        else [1.0 / col_count] * col_count
    )
    total_dxa = max(col_count * 200, round(width_emu / _EMU_PER_DXA))
    col_dxa = [max(180, round(total_dxa * ratio)) for ratio in norm]
    diff = total_dxa - sum(col_dxa)
    widest = max(range(col_count), key=lambda index: col_dxa[index])
    col_dxa[widest] = max(180, col_dxa[widest] + diff)

    table.autofit = False
    remove_property(table, "tblPr", "tblW", "_tbl")
    append_property(
        table,
        "tblPr",
        f'<w:tblW xmlns:w="{_W_NS}" w:w="{total_dxa}" w:type="dxa"/>',
        "_tbl",
    )
    remove_property(table, "tblPr", "tblLayout", "_tbl")
    append_property(
        table,
        "tblPr",
        f'<w:tblLayout xmlns:w="{_W_NS}" w:type="fixed"/>',
        "_tbl",
    )
    tbl_el = cast(XmlElement, vars(table)["_tbl"])
    old_grid = tbl_el.find(qn("w:tblGrid"))
    if old_grid is not None:
        tbl_el.remove(old_grid)
    grid_cols = "".join(f'<w:gridCol w:w="{dxa}"/>' for dxa in col_dxa)
    new_grid = cast(
        XmlElement,
        parse_xml(f'<w:tblGrid xmlns:w="{_W_NS}">{grid_cols}</w:tblGrid>'),
    )
    tbl_pr = tbl_el.find(qn("w:tblPr"))
    if tbl_pr is not None:
        tbl_pr.addnext(new_grid)
    else:
        tbl_el.insert(0, new_grid)
    for column, dxa in zip(table.columns, col_dxa, strict=True):
        column.width = Emu(dxa * _EMU_PER_DXA)
    return col_dxa


def _set_cell_width(cell: object, span_dxa: int) -> None:
    """设置单个单元格的显式宽度。Args: cell, span_dxa。"""
    tc = cast(XmlElement, vars(cell)["_tc"])
    tc_pr = tc.find(qn("w:tcPr"))
    if tc_pr is None:
        return
    old = tc_pr.find(qn("w:tcW"))
    if old is not None:
        tc_pr.remove(old)
    new_w = cast(
        XmlElement,
        parse_xml(f'<w:tcW xmlns:w="{_W_NS}" w:w="{span_dxa}" w:type="dxa"/>'),
    )
    tc_pr.insert(0, new_w)


def _cell_span(cell: object) -> int:
    """读取单元格横向跨列数。Args: cell。"""
    tc = cast(XmlElement, vars(cell)["_tc"])
    tc_pr = tc.find(qn("w:tcPr"))
    if tc_pr is None:
        return 1
    span_el = tc_pr.find(qn("w:gridSpan"))
    if span_el is None:
        return 1
    raw = span_el.attrib.get(qn("w:val"), "1")
    return max(1, int(raw)) if raw.isdigit() else 1


def _density_params(col_count: int) -> tuple[float, int, int]:
    """按列数确定表格字号与单元格留白参数。Args: col_count。"""
    if col_count >= _ULTRA_WIDE_TABLE_COLS:
        return 8.5, 32, 52
    if col_count >= _WIDE_TABLE_COLS:
        return 9.5, 36, 72
    return 10.5, 40, 100


def format_table(
    table: Table,
    document: Document,
    *,
    has_header: bool = True,
    options: TableFormatOptions | None = None,
) -> None:
    """为表格应用统一版式与自适应列宽。

    Args: table, document, has_header, options。
    """
    opts = options or TableFormatOptions(has_header=has_header)
    col_count = len(table.columns)
    if col_count == 0:
        return
    width_emu = _content_width_emu(document, opts.available_width_emu)
    ratios = opts.column_ratios or [1.0 / col_count] * col_count
    col_dxa = _apply_column_widths(table, width_emu, ratios)
    borders = "".join(
        f'<w:{edge} w:val="single" w:sz="4" w:color="{TABLE_BORDER_COLOR}"/>'
        for edge in ("top", "left", "bottom", "right", "insideH", "insideV")
    )
    remove_property(table, "tblPr", "tblBorders", "_tbl")
    append_property(
        table,
        "tblPr",
        f'<w:tblBorders xmlns:w="{_W_NS}">{borders}</w:tblBorders>',
        "_tbl",
    )
    font_pt, pad_v, pad_h = _density_params(col_count)
    seen: set[object] = set()
    for row_index, row in enumerate(table.rows):
        append_property(row, "trPr", f'<w:cantSplit xmlns:w="{_W_NS}"/>', "_tr")
        for col_index, cell in enumerate(row.cells):
            element = cast(object, vars(cell)["_tc"])
            if element in seen:
                continue
            seen.add(element)
            span = _cell_span(cell)
            span_dxa = sum(col_dxa[col_index : col_index + span])
            override = (
                opts.cell_styles.get((row_index, col_index))
                if opts.cell_styles
                else None
            )
            _set_cell_width(cell, max(180, span_dxa))
            _format_cell(
                cell,
                row_index,
                opts,
                override,
                font_pt=font_pt,
                pad_v=pad_v,
                pad_h=pad_h,
            )
            cell.vertical_alignment = _v_align(override)


def _v_align(
    override: CellStyleOverride | None,
) -> WD_CELL_VERTICAL_ALIGNMENT:
    """解析单元格垂直对齐方式。Args: override。"""
    if override and override.align_v == "top":
        return WD_CELL_VERTICAL_ALIGNMENT.TOP
    if override and override.align_v == "bottom":
        return WD_CELL_VERTICAL_ALIGNMENT.BOTTOM
    return WD_CELL_VERTICAL_ALIGNMENT.CENTER


def _h_align(align: str | None) -> WD_ALIGN_PARAGRAPH | None:
    """解析段落水平对齐方式。Args: align。"""
    mapping = {
        "left": WD_ALIGN_PARAGRAPH.LEFT,
        "center": WD_ALIGN_PARAGRAPH.CENTER,
        "right": WD_ALIGN_PARAGRAPH.RIGHT,
        "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
    }
    return mapping.get(align or "")


def _cell_fill_color(
    row_index: int,
    opts: TableFormatOptions,
    override: CellStyleOverride | None,
) -> str:
    """确定单元格的背景填充颜色。Args: row_index, opts, override。"""
    if override and override.background:
        return override.background
    is_head = (override and override.is_header) or (
        opts.has_header and row_index < opts.header_rows
    )
    if is_head:
        return TABLE_HEAD_COLOR
    if opts.is_static and not opts.has_header:
        return "FFFFFF"
    return TABLE_ZEBRA_COLOR if row_index % 2 == 0 else "FFFFFF"


def _format_paragraph(
    paragraph: Paragraph,
    cell_text: str,
    is_head: bool,
    override: CellStyleOverride | None,
    font_pt: float,
) -> None:
    """设置单元格内段落的行距、对齐与文字样式。

    Args: paragraph, cell_text, is_head, override, font_pt。
    """
    formatting = cast(ParagraphSpacing, paragraph.paragraph_format)
    if formatting.line_spacing is None:
        formatting.line_spacing = Pt(round(font_pt * 1.38, 1))
        formatting.line_spacing_rule = WD_LINE_SPACING.AT_LEAST
    if formatting.space_before is None:
        formatting.space_before = Pt(0)
    if formatting.space_after is None:
        formatting.space_after = Pt(0)
    override_align = _h_align(override.align_h if override else None)
    if paragraph.alignment is None:
        if override_align is not None:
            paragraph.alignment = override_align
        elif is_head:
            paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
        elif re.fullmatch(r"[+-]?\d+(?:,\d{3})*(?:\.\d+)?%?", cell_text):
            paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    for run in paragraph.runs:
        if run.font.size is None:
            set_font_size(run.font, font_pt)
        if override and override.color and run.font.color.rgb is None:
            with suppress(ValueError):
                run.font.color.rgb = RGBColor.from_string(override.color)
        if is_head and run.bold is None:
            run.bold = True


def _format_cell(
    cell: Cell,
    row_index: int,
    opts: TableFormatOptions,
    override: CellStyleOverride | None,
    *,
    font_pt: float,
    pad_v: int,
    pad_h: int,
) -> None:
    """设置单元格底色、留白、对齐与段落样式。

    Args: cell, row_index, opts, override, font_pt, pad_v, pad_h。
    """
    color = _cell_fill_color(row_index, opts, override)
    is_head = bool(
        (override and override.is_header)
        or (opts.has_header and row_index < opts.header_rows)
    )
    append_property(
        cell,
        "tcPr",
        f'<w:shd xmlns:w="{_W_NS}" w:fill="{color}"/>',
        "_tc",
    )
    append_property(
        cell,
        "tcPr",
        f'<w:tcMar xmlns:w="{_W_NS}">'
        f'<w:top w:w="{pad_v}" w:type="dxa"/>'
        f'<w:bottom w:w="{pad_v}" w:type="dxa"/>'
        f'<w:left w:w="{pad_h}" w:type="dxa"/>'
        f'<w:right w:w="{pad_h}" w:type="dxa"/></w:tcMar>',
        "_tc",
    )
    trimmed = cell.text.strip()
    for paragraph in cell.paragraphs:
        _format_paragraph(paragraph, trimmed, is_head, override, font_pt)

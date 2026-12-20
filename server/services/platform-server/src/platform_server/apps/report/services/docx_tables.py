"""报告静态表格的 Word 与编辑器单元格跨度、列宽与单元格样式映射。"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import cast

from docx.oxml.ns import qn
from docx.table import Table
from docx.text.paragraph import Paragraph

from platform_server.apps.report.schemas.document import DocumentNode
from platform_server.apps.report.services.docx_layout import (
    normalize_text_color,
)
from platform_server.apps.report.services.ooxml import XmlElement
from platform_server.apps.report.services.table_layout import (
    CellStyleOverride,
    normalize_ratios,
)

MAX_SPAN = 100  # 单个单元格最大合并跨度
MAX_EXPANDED_TABLE_CELLS = 10_000  # 展开网格最大单元格数


def _identity(cell: object) -> int:
    """返回单元格底层标识用于合并判定。Args: cell。"""
    return id(vars(cell)["_tc"])


def import_table(
    table: Table, convert: Callable[[Paragraph | Table], DocumentNode]
) -> DocumentNode:
    """将表格转换为文档表格节点并保留跨度与嵌套。Args: table, convert。"""
    grid = [list(row.cells) for row in table.rows]
    seen: set[int] = set()
    rows: list[DocumentNode] = []
    for row_index, cells in enumerate(grid):
        content: list[DocumentNode] = []
        for column, cell in enumerate(cells):
            identity = _identity(cell)
            if identity in seen:
                continue
            seen.add(identity)
            colspan = _horizontal_span(cells, column, identity)
            rowspan = 1
            for below in grid[row_index + 1 :]:
                if column >= len(below) or _identity(below[column]) != identity:
                    break
                rowspan += 1
            content.append(
                DocumentNode(
                    type=(
                        "tableHeader"
                        if _is_header(table, row_index)
                        else "tableCell"
                    ),
                    attrs={"colspan": colspan, "rowspan": rowspan},
                    content=[
                        convert(block) for block in cell.iter_inner_content()
                    ],
                )
            )
        rows.append(DocumentNode(type="tableRow", content=content))
    return DocumentNode(type="table", content=rows)


def _horizontal_span(
    cells: Sequence[object], column: int, identity: int
) -> int:
    """计算单元格向右连续合并的列数。Args: cells, column, identity。"""
    span = 1
    for cell in cells[column + 1 :]:
        if _identity(cell) != identity:
            break
        span += 1
    return span


def _is_header(table: Table, row_index: int) -> bool:
    """判断表格指定行是否为重复表头行。Args: table, row_index。"""
    element = cast(XmlElement, vars(table.rows[row_index])["_tr"])
    properties = element.find(qn("w:trPr"))
    return (
        properties is not None
        and properties.find(qn("w:tblHeader")) is not None
    )


@dataclass(frozen=True)
class CellPlacement:
    """可见单元格在展开网格中的位置与跨度。"""

    row: int
    column: int
    index: int
    rowspan: int
    colspan: int


def table_placements(rows: list[DocumentNode]) -> list[CellPlacement]:
    """根据单元格合并属性推导网格位置并校验合法性。Args: rows。"""
    occupied: set[tuple[int, int]] = set()
    placements: list[CellPlacement] = []
    width = 0
    for row_index, row in enumerate(rows):
        column = 0
        for index, cell in enumerate(row.content):
            while (row_index, column) in occupied:
                column += 1
            rowspan = _span(cell, "rowspan")
            colspan = _span(cell, "colspan")
            if row_index + rowspan > len(rows):
                raise ValueError("表格合并单元格超过行范围")
            width = max(width, column + colspan)
            if len(rows) * width > MAX_EXPANDED_TABLE_CELLS:
                raise ValueError(
                    "表格展开网格超过 10000 格，请减少行数或合并跨度"
                )
            region = {
                (vertical, horizontal)
                for vertical in range(row_index, row_index + rowspan)
                for horizontal in range(column, column + colspan)
            }
            if region & occupied:
                raise ValueError("表格合并单元格存在重叠，请检查合并范围")
            placements.append(
                CellPlacement(row_index, column, index, rowspan, colspan)
            )
            occupied.update(region)
            column += colspan
    return placements


def extract_column_ratios(
    rows: list[DocumentNode],
    placements: Sequence[CellPlacement],
    col_count: int,
) -> list[float] | None:
    """从静态表格提取归一化列宽比例。Args: rows, placements, col_count。"""
    if col_count <= 0:
        return None
    widths: list[float | None] = [None] * col_count
    for placement in placements:
        cell = rows[placement.row].content[placement.index]
        raw = cell.attrs.get("colwidth")
        if not isinstance(raw, list):
            continue
        for offset, item in enumerate(raw):
            target = placement.column + offset
            if (
                target < col_count
                and widths[target] is None
                and isinstance(item, (int, float))
                and not isinstance(item, bool)
                and item > 0
            ):
                widths[target] = float(item)
    known = [value for value in widths if value is not None]
    if not known:
        return None
    fallback = sum(known) / len(known)
    filled = [value if value is not None else fallback for value in widths]
    return normalize_ratios(filled)


def _parse_cell_align(raw: object) -> tuple[str | None, str | None]:
    """解析单元格水平与垂直对齐设置。Args: raw。"""
    if not isinstance(raw, str) or not raw.strip():
        return None, None
    parts = raw.strip().lower().replace("_", "-").split("-")
    align_h = next(
        (p for p in parts if p in ("left", "center", "right", "justify")), None
    )
    align_v = next(
        (p for p in parts if p in ("top", "middle", "center", "bottom")), None
    )
    return align_h, ("center" if align_v == "middle" else align_v)


def extract_cell_styles(
    rows: list[DocumentNode], placements: Sequence[CellPlacement]
) -> dict[tuple[int, int], CellStyleOverride]:
    """提取单元格底色、文字色、对齐和表头标记。Args: rows, placements。"""
    styles: dict[tuple[int, int], CellStyleOverride] = {}
    for placement in placements:
        cell = rows[placement.row].content[placement.index]
        bg_raw = cell.attrs.get("background") or cell.attrs.get(
            "backgroundColor"
        )
        bg = normalize_text_color(bg_raw) if isinstance(bg_raw, str) else None
        fg_raw = cell.attrs.get("color")
        fg = normalize_text_color(fg_raw) if isinstance(fg_raw, str) else None
        align_h, align_v = _parse_cell_align(cell.attrs.get("align"))
        is_header = cell.type == "tableHeader"
        if bg or fg or align_h or align_v or is_header:
            styles[(placement.row, placement.column)] = CellStyleOverride(
                background=bg,
                color=fg,
                align_h=align_h,
                align_v=align_v,
                is_header=is_header,
            )
    return styles


def header_row_count(rows: list[DocumentNode]) -> int:
    """计算表格顶部连续表头行数。Args: rows。"""
    count = 0
    for row in rows:
        if row.content and all(
            cell.type == "tableHeader" for cell in row.content
        ):
            count += 1
        elif count == 0 and any(
            cell.type == "tableHeader" for cell in row.content
        ):
            return 1
        else:
            break
    return count


def _span(cell: DocumentNode, name: str) -> int:
    """读取并校验单元格合并跨度数值。Args: cell, name。"""
    raw = cell.attrs.get(name)
    value = 1 if raw is None else raw
    if (
        not isinstance(value, int)
        or isinstance(value, bool)
        or not 1 <= value <= MAX_SPAN
    ):
        raise ValueError("表格合并跨度必须是 1～100 的整数")
    return value

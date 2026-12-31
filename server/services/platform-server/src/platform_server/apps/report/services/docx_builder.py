"""将报告文档结构与试算结果生成为 Word 文档。"""

import io
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Protocol

from docx import Document
from docx.document import Document as WordDocument
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.shared import Cm, Emu, Pt, RGBColor
from docx.table import Table
from docx.text.paragraph import Paragraph
from docx.text.run import Run

from platform_server.apps.report.schemas.document import (
    DocumentMark,
    DocumentNode,
)
from platform_server.apps.report.schemas.preview import NodeValue, PreviewOut
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.chart_ooxml import add_chart
from platform_server.apps.report.services.chart_raster import render_chart
from platform_server.apps.report.services.document import (
    node_label,
    number_attr,
    text_attr,
)
from platform_server.apps.report.services.docx_blocks import (
    add_horizontal_rule,
    add_image_paragraph,
    apply_extra_marks,
    content_width_emu,
    inline_special_text,
    style_blockquote,
    write_code_block,
)
from platform_server.apps.report.services.docx_layout import (
    apply_paragraph_layout,
    normalize_text_color,
)
from platform_server.apps.report.services.docx_page import add_toc, apply_page
from platform_server.apps.report.services.docx_tables import (
    extract_cell_styles,
    extract_column_ratios,
    header_row_count,
    table_placements,
)
from platform_server.apps.report.services.ooxml import (
    append_property,
    sanitize_xml_text,
)
from platform_server.apps.report.services.table_layout import (
    TableFormatOptions,
    compute_column_weights,
    format_table,
)
from platform_server.apps.report.services.typography import (
    point_size,
    set_font_family,
    set_font_size,
)

_NATIVE_CHART_POINT_LIMIT = 366  # 原生图表数据点上限


class BlockParent(Protocol):
    """文档或单元格的块级写入接口。"""

    def add_paragraph(self, text: str = "") -> Paragraph:
        """追加文本段落。Args: text。"""
        ...

    def add_table(self, rows: int, cols: int) -> Table:
        """追加表格。Args: rows, cols。"""
        ...

    @property
    def paragraphs(self) -> list[Paragraph]:
        """返回当前容器中的段落列表。"""
        ...


@dataclass
class RenderState:
    """单份文档生成过程共享的上下文状态。"""

    document: WordDocument
    preview: PreviewOut
    font_family: str = "宋体"
    images: Mapping[str, bytes] = field(default_factory=dict[str, bytes])
    warnings: list[str] = field(default_factory=list[str])
    list_style: str | None = None
    list_depth: int = 0
    is_in_blockquote: bool = False
    ordered_counter: int | None = None
    headings: list[tuple[int, str]] = field(
        default_factory=list[tuple[int, str]]
    )
    available_width_emu: int | None = None


@dataclass(frozen=True)
class WordResult:
    """生成的 Word 文档字节与提示清单。"""

    payload: bytes
    warnings: tuple[str, ...]


def build_docx(
    template: TemplateBody,
    preview: PreviewOut,
    *,
    images: Mapping[str, bytes] | None = None,
) -> WordResult:
    """根据模板与试算结果生成 Word 文档。Args: template, preview, images。"""
    document = Document()
    apply_page(document, template.page_json, period=preview.period)
    nodes = template.doc_json.content
    has_title = bool(
        nodes
        and nodes[0].type == "heading"
        and nodes[0].attrs.get("level", 1) == 1
    )
    toc_headings = _collect_headings(
        nodes[1:] if has_title else nodes,
        preview,
        start_index=1 if has_title else 0,
    )
    state = RenderState(
        document=document,
        preview=preview,
        font_family=template.page_json.font_family,
        images=images or {},
        warnings=list(preview.warnings),
        headings=toc_headings,
        available_width_emu=content_width_emu(document),
    )
    has_explicit_toc = _has_node_type(nodes, "toc")
    if (
        template.page_json.is_toc_enabled
        and not has_explicit_toc
        and not has_title
    ):
        add_toc(document, toc_headings)
    for index, node in enumerate(nodes):
        _block(state, document, node, f"content.{index}")
        if index == 0 and has_title and document.paragraphs:
            document.paragraphs[0].style = "Title"
            if template.page_json.is_toc_enabled and not has_explicit_toc:
                add_toc(document, toc_headings)
    if state.warnings:
        document.add_heading("数据与版式提示", level=2)
        for warning in dict.fromkeys(state.warnings):
            document.add_paragraph(sanitize_xml_text(warning))
    output = io.BytesIO()
    document.save(output)
    return WordResult(
        payload=output.getvalue(), warnings=tuple(dict.fromkeys(state.warnings))
    )


def _has_node_type(nodes: list[DocumentNode], target: str) -> bool:
    """判断节点树中是否包含指定类型节点。Args: nodes, target。"""
    stack = list(nodes)
    while stack:
        current = stack.pop()
        if current.type == target:
            return True
        stack.extend(current.content)
    return False


def _heading_text(node: DocumentNode, path: str, preview: PreviewOut) -> str:
    """提取标题节点的展开显示文本。Args: node, path, preview。"""
    parts: list[str] = []
    for index, child in enumerate(node.content):
        if child.type == "text":
            parts.append(child.text or "")
        elif child.type in ("metricRef", "condText"):
            value = preview.nodes.get(f"{path}.content.{index}")
            parts.append(value.text if value else "")
    return "".join(parts).strip()


def _collect_headings(
    nodes: list[DocumentNode], preview: PreviewOut, *, start_index: int = 0
) -> list[tuple[int, str]]:
    """收集标题层级与显示文本。Args: nodes, preview, start_index。"""
    collected: list[tuple[int, str]] = []
    for offset, node in enumerate(nodes):
        path = f"content.{start_index + offset}"
        if node.type == "heading":
            raw_level = node.attrs.get("level", 1)
            level = raw_level if isinstance(raw_level, int) else 1
            text = _heading_text(node, path, preview)
            if text:
                collected.append((max(1, min(6, level)), text))
    return collected


_CONTAINER_BLOCKS = frozenset(  # 容器型块级节点类型
    (
        "bulletList",
        "orderedList",
        "listItem",
        "taskList",
        "taskItem",
        "blockquote",
        "callout",
        "doc",
    )
)


def _render_toc_block(
    state: RenderState, parent: BlockParent, _node: DocumentNode, _path: str
) -> None:
    """在文档根级别写入目录块。Args: state, parent, _node, _path。"""
    if isinstance(parent, WordDocument):
        add_toc(parent, state.headings)


def _render_page_break_block(
    _state: RenderState, parent: BlockParent, _node: DocumentNode, _path: str
) -> None:
    """写入分页符块。Args: _state, parent, _node, _path。"""
    _render_page_break(parent)


def _render_rule_block(
    _state: RenderState, parent: BlockParent, _node: DocumentNode, _path: str
) -> None:
    """写入水平分割线块。Args: _state, parent, _node, _path。"""
    add_horizontal_rule(parent.add_paragraph())


def _render_code_block(
    _state: RenderState, parent: BlockParent, node: DocumentNode, _path: str
) -> None:
    """写入代码块。Args: _state, parent, node, _path。"""
    write_code_block(parent.add_paragraph(), node)


def _block(
    state: RenderState, parent: BlockParent, node: DocumentNode, path: str
) -> None:
    """分发渲染单个块级节点。Args: state, parent, node, path。"""
    handlers: dict[
        str, Callable[[RenderState, BlockParent, DocumentNode, str], None]
    ] = {
        "paragraph": _render_text_block,
        "heading": _render_text_block,
        "table": _table,
        "pageBreak": _render_page_break_block,
        "toc": _render_toc_block,
        "horizontalRule": _render_rule_block,
        "codeBlock": _render_code_block,
        "image": _render_image_block,
        "dsTable": _business_block,
        "dsChart": _business_block,
    }
    handler = handlers.get(node.type)
    if handler is not None:
        handler(state, parent, node, path)
        return
    if node.type in _CONTAINER_BLOCKS:
        _container_block(state, parent, node, path)
        return
    state.warnings.append(f"{node_label(path, node)}：不支持，未写入")
    if node.text:
        parent.add_paragraph(sanitize_xml_text(node.text))


def _render_page_break(parent: BlockParent) -> None:
    """向容器追加分页符段落。Args: parent。"""
    paragraph = parent.add_paragraph()
    paragraph.paragraph_format.space_before = Pt(0)
    paragraph.paragraph_format.space_after = Pt(0)
    paragraph.paragraph_format.line_spacing = Pt(1)
    paragraph.add_run().add_break(WD_BREAK.PAGE)


def _render_image_block(
    state: RenderState, parent: BlockParent, node: DocumentNode, path: str
) -> None:
    """渲染图片块并在不可用时记录提示。Args: state, parent, node, path。"""
    paragraph = parent.add_paragraph()
    max_width = state.available_width_emu or content_width_emu(state.document)
    if not add_image_paragraph(paragraph, node, state.images, max_width):
        state.warnings.append(
            f"{node_label(path, node)}：图片不可用或格式不受支持，未写入"
        )


def _render_text_block(
    state: RenderState, parent: BlockParent, node: DocumentNode, path: str
) -> None:
    """渲染段落或标题块。Args: state, parent, node, path。"""
    paragraph = parent.add_paragraph()
    if state.list_style and node.type == "paragraph":
        paragraph.style = state.list_style
        if state.list_depth > 1:
            paragraph.paragraph_format.left_indent = Cm(
                0.65 * (state.list_depth - 1)
            )
    _set_paragraph_style(paragraph, node)
    if state.is_in_blockquote:
        style_blockquote(paragraph)
    _paragraph(state, paragraph, node, path)


def _container_block(
    state: RenderState, parent: BlockParent, node: DocumentNode, path: str
) -> None:
    """渲染列表、引用或提示容器块。Args: state, parent, node, path。"""
    if node.type == "taskItem":
        _render_task_item(state, parent, node, path)
        return
    if node.type == "callout":
        _render_callout(state, parent, node, path)
        return
    prev_style = state.list_style
    prev_depth = state.list_depth
    prev_quote = state.is_in_blockquote
    prev_counter = state.ordered_counter
    if node.type == "bulletList":
        state.list_style = "List Bullet"
        state.list_depth = prev_depth + 1
    elif node.type == "orderedList":
        start_val = node.attrs.get("start", 1)
        start = (
            start_val if isinstance(start_val, int) and start_val >= 1 else 1
        )
        state.list_style = (
            "List Number" if start == 1 and prev_depth == 0 else None
        )
        state.ordered_counter = start if state.list_style is None else None
        state.list_depth = prev_depth + 1
    elif node.type == "blockquote":
        state.is_in_blockquote = True
    try:
        for index, child in enumerate(node.content):
            child_path = f"{path}.content.{index}"
            if (
                node.type == "listItem"
                and index == 0
                and state.ordered_counter is not None
                and child.type == "paragraph"
            ):
                _render_numbered_item(state, parent, child, child_path)
            else:
                _block(state, parent, child, child_path)
    finally:
        state.list_style = prev_style
        state.list_depth = prev_depth
        state.is_in_blockquote = prev_quote
        state.ordered_counter = prev_counter


def _render_numbered_item(
    state: RenderState, parent: BlockParent, node: DocumentNode, path: str
) -> None:
    """渲染带序号的列表项首段。Args: state, parent, node, path。"""
    number = state.ordered_counter or 1
    state.ordered_counter = number + 1
    paragraph = parent.add_paragraph()
    paragraph.paragraph_format.left_indent = Cm(0.65 * max(1, state.list_depth))
    paragraph.add_run(f"{number}. ")
    _paragraph(state, paragraph, node, path)


def _render_task_item(
    state: RenderState, parent: BlockParent, node: DocumentNode, path: str
) -> None:
    """渲染任务列表项。Args: state, parent, node, path。"""
    checked = bool(node.attrs.get("checked"))
    prefix = "☑ " if checked else "☐ "
    for index, child in enumerate(node.content):
        child_path = f"{path}.content.{index}"
        if index == 0 and child.type == "paragraph":
            paragraph = parent.add_paragraph()
            paragraph.paragraph_format.left_indent = Cm(0.55)
            paragraph.add_run(prefix)
            _paragraph(state, paragraph, child, child_path)
        else:
            _block(state, parent, child, child_path)


def _render_callout(
    state: RenderState, parent: BlockParent, node: DocumentNode, path: str
) -> None:
    """渲染提示块容器。Args: state, parent, node, path。"""
    prev_quote = state.is_in_blockquote
    state.is_in_blockquote = True
    try:
        for index, child in enumerate(node.content):
            _block(state, parent, child, f"{path}.content.{index}")
    finally:
        state.is_in_blockquote = prev_quote


def _inline_child(
    state: RenderState,
    paragraph: Paragraph,
    child: DocumentNode,
    child_path: str,
) -> None:
    """渲染段落内行内节点。Args: state, paragraph, child, child_path。"""
    if child.type == "text":
        _marks(paragraph.add_run(sanitize_xml_text(child.text or "")), child)
        return
    if child.type == "hardBreak":
        paragraph.add_run().add_break()
        return
    if child.type in ("metricRef", "condText"):
        value = state.preview.nodes.get(child_path)
        _marks(
            paragraph.add_run(
                sanitize_xml_text(value.text)
                if value is not None
                else "[数据未配置]"
            ),
            child,
        )
        return
    if child.type == "inlineImage":
        max_w = state.available_width_emu or content_width_emu(state.document)
        if not add_image_paragraph(paragraph, child, state.images, max_w):
            state.warnings.append(
                f"{node_label(child_path, child)}：行内图片未写入"
            )
        return
    special = inline_special_text(child)
    if special is not None:
        _marks(paragraph.add_run(sanitize_xml_text(special)), child)
        return
    state.warnings.append(f"{node_label(child_path, child)}：行内无法保留")


def _paragraph(
    state: RenderState, paragraph: Paragraph, node: DocumentNode, path: str
) -> None:
    """应用段落排版并渲染行内内容。Args: state, paragraph, node, path。"""
    alignments = {
        "left": WD_ALIGN_PARAGRAPH.LEFT,
        "center": WD_ALIGN_PARAGRAPH.CENTER,
        "right": WD_ALIGN_PARAGRAPH.RIGHT,
        "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
        "distributed": WD_ALIGN_PARAGRAPH.DISTRIBUTE,
    }
    alignment = node.attrs.get("textAlign")
    if isinstance(alignment, str) and alignment in alignments:
        paragraph.alignment = alignments[alignment]
    apply_paragraph_layout(paragraph, node)
    for index, child in enumerate(node.content):
        _inline_child(state, paragraph, child, f"{path}.content.{index}")


def _marks(run: Run, node: DocumentNode) -> None:
    """将行内格式标记应用到文本片段。Args: run, node。"""
    for mark in node.marks:
        if mark.type in ("bold", "italic", "underline", "strike"):
            target = run.font if mark.type == "strike" else run
            setattr(target, mark.type, True)
        elif mark.type == "textStyle":
            _text_style(run, mark)
            apply_extra_marks(run, mark)
        elif mark.type in ("subscript", "superscript"):
            setattr(run.font, mark.type, True)
        elif mark.type in ("highlight", "code", "link"):
            apply_extra_marks(run, mark)


def _set_paragraph_style(paragraph: Paragraph, node: DocumentNode) -> None:
    """按节点类型设置段落样式。Args: paragraph, node。"""
    if node.type == "heading":
        level = node.attrs.get("level", 1)
        heading_level = max(1, min(6, level)) if isinstance(level, int) else 1
        paragraph.style = f"Heading {heading_level}"


def _text_style(run: Run, mark: DocumentMark) -> None:
    """将字体、字号和颜色样式应用到文本片段。Args: run, mark。"""
    font = mark.attrs.get("fontFamily")
    if isinstance(font, str):
        set_font_family(run.font, font)
    size = mark.attrs.get("fontSize")
    if isinstance(size, str):
        points = point_size(size)
        if points is not None:
            set_font_size(run.font, points)
    color = mark.attrs.get("color")
    if isinstance(color, str):
        _set_color(run, color)


def _set_color(run: Run, color: str) -> None:
    """为文本片段设置文字颜色。Args: run, color。"""
    normalized = normalize_text_color(color)
    if normalized is None:
        return
    try:
        run.font.color.rgb = RGBColor.from_string(normalized)
    except ValueError:
        return


def _table(
    state: RenderState,
    parent: BlockParent,
    node: DocumentNode,
    path: str,
) -> None:
    """渲染静态表格及其合并布局与样式。Args: state, parent, node, path。"""
    rows = node.content
    if not rows:
        return
    placements = table_placements(rows)
    columns = max(
        (cell.column + cell.colspan for cell in placements), default=1
    )
    table = parent.add_table(rows=len(rows), cols=columns)
    table.style = "Table Grid"
    ratios = extract_column_ratios(rows, placements, columns)
    cell_styles = extract_cell_styles(rows, placements)
    avail = state.available_width_emu or content_width_emu(state.document)
    norm_ratios = ratios or [1.0 / columns] * columns
    for placement in placements:
        cell = rows[placement.row].content[placement.index]
        target = table.cell(placement.row, placement.column)
        if placement.colspan > 1 or placement.rowspan > 1:
            target = target.merge(
                table.cell(
                    placement.row + placement.rowspan - 1,
                    placement.column + placement.colspan - 1,
                )
            )
        cell_path = f"{path}.content.{placement.row}.content.{placement.index}"
        cell_ratio = sum(
            norm_ratios[placement.column : placement.column + placement.colspan]
        )
        prev_width = state.available_width_emu
        state.available_width_emu = max(
            int(Cm(1.5)), int(avail * cell_ratio) - 127_000
        )
        try:
            _cell_blocks(state, target, cell, cell_path)
        finally:
            state.available_width_emu = prev_width
    head_rows = header_row_count(rows)
    for row_idx in range(head_rows):
        _repeat_header(table.rows[row_idx])
    format_table(
        table,
        state.document,
        options=TableFormatOptions(
            has_header=head_rows > 0,
            header_rows=max(1, head_rows),
            column_ratios=ratios,
            available_width_emu=avail,
            cell_styles=cell_styles,
            is_static=True,
        ),
    )


def _cell_blocks(
    state: RenderState, target: BlockParent, cell: DocumentNode, path: str
) -> None:
    """渲染表格单元格内的块级内容。Args: state, target, cell, path。"""
    for index, child in enumerate(cell.content):
        child_path = f"{path}.content.{index}"
        if index == 0 and child.type in ("paragraph", "heading"):
            paragraph = target.paragraphs[0]
            _set_paragraph_style(paragraph, child)
            _paragraph(state, paragraph, child, child_path)
        else:
            _block(state, target, child, child_path)


def _business_block(
    state: RenderState,
    parent: BlockParent,
    node: DocumentNode,
    path: str,
) -> None:
    """渲染数据表格或图表业务块。Args: state, parent, node, path。"""
    value = state.preview.nodes.get(path)
    if value is None or value.text:
        parent.add_paragraph(
            sanitize_xml_text(value.text) if value else "[数据未配置]"
        )
        return
    if value.title:
        parent.add_paragraph(sanitize_xml_text(value.title)).style = "Caption"
    if node.type == "dsChart":
        if not isinstance(parent, WordDocument):
            state.warnings.append(f"{node_label(path, node)}：表格内图表未生成")
            return
        _draw_chart(state, parent, node, value, path)
    else:
        _data_table(state, parent, value)


def _draw_chart(
    state: RenderState,
    document: WordDocument,
    node: DocumentNode,
    value: NodeValue,
    path: str,
) -> None:
    """向文档渲染图表节点。Args: state, document, node, value, path。"""
    native = text_attr(node, "render", "native") == "native"
    decimals_raw = node.attrs.get("decimals")
    decimals = (
        int(number_attr(node, "decimals", 2))
        if decimals_raw is not None
        else None
    )
    width_emu = state.available_width_emu or content_width_emu(document)
    width_cm = width_emu / 360_000
    if (
        native
        and value.kind != "pie"
        and len(value.categories) > _NATIVE_CHART_POINT_LIMIT
        and _dense_chart(document, value, width_emu, width_cm)
    ):
        state.warnings.append(
            f"{node_label(path, node)}："
            "高密度趋势已生成高清图像，保留全部数据点"
        )
        return
    if native:
        try:
            add_chart(
                document,
                value,
                decimals=decimals,
                font_family=state.font_family,
            )
            return
        except (ValueError, SyntaxError):
            state.warnings.append(
                f"{node_label(path, node)}：原生图表失败，已尝试位图"
            )
    try:
        payload = render_chart(value, width_cm=width_cm)
        document.add_picture(io.BytesIO(payload), width=Emu(width_emu))
        paragraph = document.paragraphs[-1]
        paragraph.paragraph_format.line_spacing = 1.0
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    except (ValueError, RuntimeError):
        state.warnings.append(
            f"{node_label(path, node)}：位图生成失败，请检查中文字体"
        )
        document.add_paragraph("[图表不可用]")


def _dense_chart(
    document: WordDocument, value: NodeValue, width_emu: int, width_cm: float
) -> bool:
    """渲染高密度图表图像。Args: document, value, width_emu, width_cm。"""
    try:
        payload = render_chart(value, width_cm=width_cm)
    except (ValueError, RuntimeError):
        return False
    document.add_picture(io.BytesIO(payload), width=Emu(width_emu))
    paragraph = document.paragraphs[-1]
    paragraph.paragraph_format.line_spacing = 1.0
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    return True


def _data_table(
    state: RenderState, parent: BlockParent, value: NodeValue
) -> None:
    """渲染业务数据表格。Args: state, parent, value。"""
    if not value.columns:
        parent.add_paragraph("暂无数据")
        return
    table = parent.add_table(rows=1, cols=len(value.columns))
    table.style = "Table Grid"
    for index, name in enumerate(value.columns):
        table.rows[0].cells[index].text = sanitize_xml_text(name)
    _repeat_header(table.rows[0])
    for row in value.rows:
        cells = table.add_row().cells
        for index, text in enumerate(row[: len(cells)]):
            cells[index].text = sanitize_xml_text(text)
    ratios = compute_column_weights(value.columns, value.rows)
    format_table(
        table,
        state.document,
        options=TableFormatOptions(
            has_header=True,
            header_rows=1,
            column_ratios=ratios,
            available_width_emu=state.available_width_emu,
            is_static=False,
        ),
    )


def _repeat_header(row: object) -> None:
    """标记表格行在跨页时重复表头。Args: row。"""
    append_property(
        row,
        "trPr",
        '<w:tblHeader xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
        attribute="_tr",
    )

"""验证报告表格合并单元格的属性去重与顺序契约。"""

from docx import Document
from docx.oxml.ns import qn
from docx.shared import Cm

from platform_server.apps.report.services.docx_blocks import content_width_emu
from platform_server.apps.report.services.table_layout import format_table


def merged_table_properties() -> list[list[str]]:
    """生成含横向与纵向合并的表格各单元格属性元素名。"""
    document = Document()
    table = document.add_table(rows=3, cols=3)
    table.cell(0, 0).merge(table.cell(0, 2))
    table.cell(1, 0).merge(table.cell(2, 0))
    format_table(table, document)
    return [
        [child.tag.split("}")[1] for child in properties]
        for properties in table._tbl.iter(qn("w:tcPr"))
    ]


def test_a_merged_cell_gets_at_most_one_shading_and_one_margin() -> None:
    """验证合并单元格最多仅包含一份底纹与一份内边距属性。"""
    formatted = [names for names in merged_table_properties() if "shd" in names]
    assert len(formatted) == 6
    for names in merged_table_properties():
        assert names.count("shd") <= 1
        assert names.count("tcMar") <= 1


def test_shading_and_margins_precede_the_vertical_alignment() -> None:
    """验证底纹与内边距属性位于垂直对齐属性之前。"""
    for names in merged_table_properties():
        if "shd" in names:
            shading, margins = names.index("shd"), names.index("tcMar")
            assert shading < margins < names.index("vAlign")


def test_content_width_emu_respects_zero_margins() -> None:
    """验证正文可用宽度在零页边距时按零计算而不回落默认边距。"""
    document = Document()
    section = document.sections[0]
    section.page_width = Cm(20)
    section.left_margin = Cm(0)
    section.right_margin = Cm(0)
    assert section.page_width is not None
    assert content_width_emu(document) == int(section.page_width)

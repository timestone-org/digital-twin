"""验证工作簿与演示文稿解析的行展开、表头继承与非文本容错契约。"""

from io import BytesIO

from openpyxl import Workbook
from pptx import Presentation
from pptx.util import Inches

from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.parsing.office import (
    PptxParser,
    XlsxParser,
)


def _raw(name: str, body: bytes) -> RawItem:
    """构造测试用原件。Args: name, body。"""
    return RawItem(filename=name, media_type="", content=body)


def _xlsx(sheets: dict[str, list[list[object]]]) -> bytes:
    """按给定工作表数据生成测试工作簿字节。Args: sheets。"""
    book = Workbook()
    book.remove(book.active)
    for name, rows in sheets.items():
        sheet = book.create_sheet(name)
        for row in rows:
            sheet.append(row)
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def test_xlsx_header_is_folded_into_every_row() -> None:
    """验证工作簿数据行携带表头列名。"""
    made = XlsxParser().parse(
        _raw(
            "台账.xlsx",
            _xlsx({"1月": [["点位", "值"], ["出口温度", 65]]}),
        )
    )
    rows = [one for one in made.blocks if one.kind == "table_row"]
    assert rows[0].text == "点位=出口温度 | 值=65"
    assert rows[0].locator.sheet == "1月"
    assert rows[0].locator.row == 2


def test_xlsx_columns_without_a_header_still_get_kept() -> None:
    """验证缺少表头列名的单元格仍被保留并编号。"""
    made = XlsxParser().parse(
        _raw("a.xlsx", _xlsx({"表": [["点位"], ["出口温度", 65]]}))
    )
    rows = [one for one in made.blocks if one.kind == "table_row"]
    assert "第2列=65" in rows[0].text


def test_xlsx_blank_rows_are_dropped() -> None:
    """验证工作簿空白行会被过滤。"""
    made = XlsxParser().parse(
        _raw(
            "a.xlsx",
            _xlsx({"表": [["点位"], [None, None], ["出口温度"]]}),
        )
    )
    rows = [one for one in made.blocks if one.kind == "table_row"]
    assert len(rows) == 1


def test_xlsx_scans_every_sheet() -> None:
    """验证工作簿解析覆盖全部工作表。"""
    made = XlsxParser().parse(
        _raw(
            "a.xlsx",
            _xlsx({"甲": [["列"], ["一"]], "乙": [["列"], ["二"]]}),
        )
    )
    sheets = {one.locator.sheet for one in made.blocks}
    assert sheets == {"甲", "乙"}


def _pptx(slides: list[list[str]]) -> bytes:
    """按给定幻灯片文本生成测试演示文稿字节。Args: slides。"""
    deck = Presentation()
    blank = deck.slide_layouts[6]
    for texts in slides:
        slide = deck.slides.add_slide(blank)
        for index, text in enumerate(texts):
            box = slide.shapes.add_textbox(
                Inches(1), Inches(1 + index), Inches(4), Inches(1)
            )
            box.text_frame.text = text
    buffer = BytesIO()
    deck.save(buffer)
    return buffer.getvalue()


def test_pptx_first_box_on_a_slide_is_its_heading() -> None:
    """验证幻灯片首个文本框作为标题并向下传递路径。"""
    made = PptxParser().parse(
        _raw("汇报.pptx", _pptx([["冷却水系统", "出口温度 65 ℃"]]))
    )
    assert made.blocks[0].kind == "heading"
    assert made.blocks[1].locator.path == ("冷却水系统",)


def test_pptx_page_numbers_start_at_one() -> None:
    """验证演示文稿页码从 1 开始计数。"""
    made = PptxParser().parse(_raw("a.pptx", _pptx([["甲"], ["乙"]])))
    assert [one.locator.page for one in made.blocks] == [1, 2]


def test_pptx_shapes_without_text_never_raise() -> None:
    """验证不含文本的形状不会中断演示文稿解析。"""
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    slide.shapes.add_table(2, 2, Inches(1), Inches(1), Inches(4), Inches(2))
    box = slide.shapes.add_textbox(Inches(1), Inches(4), Inches(4), Inches(1))
    box.text_frame.text = "正文"
    buffer = BytesIO()
    deck.save(buffer)
    made = PptxParser().parse(_raw("a.pptx", buffer.getvalue()))
    assert [one.text for one in made.blocks] == ["正文"]

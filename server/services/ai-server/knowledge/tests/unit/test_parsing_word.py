"""验证 Word 文档解析的标题路径、表格展开、特殊元素提取与图片处理契约。"""

from io import BytesIO

import pytest
from docx import Document
from docx.document import Document as DocxDocument
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml.ns import nsdecls
from docx.oxml.parser import parse_xml
from docx.shared import Inches
from docx.table import Table

from knowledge_server.apps.knowledge.services.parsing import RawItem, word
from knowledge_server.apps.knowledge.services.parsing.word import (
    MAX_BLOCKS,
    NO_CAPTION,
    DocxParser,
)

_PNG = bytes.fromhex(  # 测试用占位图片字节
    "89504e470d0a1a0a0000000d4948445200000001000000010806"
    "0000001f15c4890000000d4944415478da63fcffff3f03000500"
    "01ff8a5dbe7f0000000049454e44ae426082"
)
_OTHER_PNG = bytes.fromhex(  # 另一张测试占位图片
    "89504e470d0a1a0a0000000d4948445200000001000000010806"
    "0000001f15c4890000000d4944415478da6364f8cfc000000202"
    "01003b0d1b0f0000000049454e44ae426082"
)

_TEXTBOX_RUN = (  # 测试用文本框 XML 模板
    '<w:r %s xmlns:mc="http://schemas.openxmlformats.org/'
    'markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/'
    'office/word/2010/wordprocessingShape" '
    'xmlns:v="urn:schemas-microsoft-com:vml">'
    "<mc:AlternateContent>"
    '<mc:Choice Requires="wps"><w:drawing><wps:txbx><w:txbxContent>'
    "<w:p><w:r><w:t>%s</w:t></w:r></w:p>"
    "</w:txbxContent></wps:txbx></w:drawing></mc:Choice>"
    "<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>"
    "<w:p><w:r><w:t>%s</w:t></w:r></w:p>"
    "</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback>"
    "</mc:AlternateContent></w:r>"
)


def _raw(name: str, body: bytes) -> RawItem:
    """构造测试用原件。Args: name, body。"""
    return RawItem(filename=name, media_type="", content=body)


def _saved(document: DocxDocument) -> bytes:
    """将 Word 文档序列化为字节。Args: document。"""
    buffer = BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def _parsed(document: DocxDocument) -> list[tuple[str, str]]:
    """解析测试文档并返回块类型与文本列表。Args: document。"""
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    return [(one.kind, one.text) for one in made.blocks]


def test_docx_headings_build_a_path() -> None:
    """验证英文标题样式构建层级定位路径。"""
    document = Document()
    document.add_paragraph("第一章", style="Heading 1")
    document.add_paragraph("1.1 冷却水", style="Heading 2")
    document.add_paragraph("出口温度不得高于 65 ℃")
    made = DocxParser().parse(_raw("手册.docx", _saved(document)))
    body = made.blocks[-1]
    assert body.text == "出口温度不得高于 65 ℃"
    assert body.locator.path == ("第一章", "1.1 冷却水")


def test_chinese_style_names_are_headings_too() -> None:
    """验证中文标题样式同样被识别为层级标题。"""
    document = Document()
    document.styles.add_style("标题 1", WD_STYLE_TYPE.PARAGRAPH).base_style = (
        document.styles["Heading 1"]
    )
    document.add_paragraph("第一章", style="标题 1")
    document.add_paragraph("正文")
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    assert made.blocks[0].kind == "heading"
    assert made.blocks[-1].locator.path == ("第一章",)


def test_empty_paragraphs_are_dropped() -> None:
    """验证空白段落会被过滤。"""
    document = Document()
    for text in ("甲", "   ", "乙"):
        document.add_paragraph(text)
    assert _parsed(document) == [("paragraph", "甲"), ("paragraph", "乙")]


def _with_table(document: DocxDocument) -> Table:
    """在文档末尾添加两行两列测试表格。Args: document。"""
    table = document.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "点位"
    table.cell(0, 1).text = "上限"
    table.cell(1, 0).text = "出口温度"
    table.cell(1, 1).text = "65"
    return table


def test_a_table_keeps_its_place_in_the_document() -> None:
    """验证表格保持在文档正文中的原始顺序。"""
    document = Document()
    document.add_paragraph("表前正文")
    _with_table(document)
    document.add_paragraph("表后正文")
    assert [one[0] for one in _parsed(document)] == [
        "paragraph",
        "table_row",
        "table_row",
        "paragraph",
    ]
    assert _parsed(document)[-1] == ("paragraph", "表后正文")


def test_table_rows_inherit_the_heading_above_them() -> None:
    """验证表格行继承其前方的章节标题路径。"""
    document = Document()
    document.add_paragraph("第一章", style="Heading 1")
    _with_table(document)
    document.add_paragraph("第二章", style="Heading 1")
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    rows = [one for one in made.blocks if one.kind == "table_row"]
    assert rows[0].locator.path == ("第一章",)


def test_the_table_header_is_folded_into_every_row() -> None:
    """验证表格数据行携带表头列名。"""
    document = Document()
    _with_table(document)
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    rows = [one for one in made.blocks if one.kind == "table_row"]
    assert rows[0].text == "点位 | 上限"
    assert rows[1].text == "点位=出口温度 | 上限=65"
    assert (rows[1].locator.sheet, rows[1].locator.row) == ("表 1", 2)


def test_merged_cells_are_not_repeated() -> None:
    """验证合并单元格文本在行输出中不重复出现。"""
    document = Document()
    table = document.add_table(rows=2, cols=3)
    table.cell(0, 0).merge(table.cell(0, 1))
    table.cell(0, 0).text = "冷却水"
    table.cell(0, 2).text = "备注"
    table.cell(1, 0).text = "甲"
    table.cell(1, 1).text = "乙"
    table.cell(1, 2).text = "丙"
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    rows = [one for one in made.blocks if one.kind == "table_row"]
    assert rows[0].text == "冷却水 | 备注"


def test_blank_table_rows_are_dropped() -> None:
    """验证表格空白行会被过滤。"""
    document = Document()
    table = document.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "列"
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    assert len([one for one in made.blocks if one.kind == "table_row"]) == 1


def test_two_tables_get_distinct_locators() -> None:
    """验证同文档多张表格获得不同定位名。"""
    document = Document()
    _with_table(document)
    document.add_paragraph("中间")
    _with_table(document)
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    sheets = {
        one.locator.sheet for one in made.blocks if one.kind == "table_row"
    }
    assert sheets == {"表 1", "表 2"}


def test_list_paragraphs_keep_their_own_kind() -> None:
    """验证列表段落保留为独立的列表项块类型。"""
    document = Document()
    document.add_paragraph("甲", style="List Bullet")
    document.add_paragraph("乙", style="List Number")
    document.add_paragraph("普通段落")
    assert _parsed(document) == [
        ("list_item", "甲"),
        ("list_item", "乙"),
        ("paragraph", "普通段落"),
    ]


def test_a_nested_list_style_reports_its_depth() -> None:
    """验证嵌套列表样式输出对应层级深度。"""
    document = Document()
    document.add_paragraph("甲", style="List Bullet")
    document.add_paragraph("甲一", style="List Bullet 2")
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    assert [one.level for one in made.blocks] == [1, 2]


def test_hyperlink_text_stays_in_the_paragraph() -> None:
    """验证段落超链接文本被完整保留。"""
    document = Document()
    paragraph = document.add_paragraph("详见 ")
    link = parse_xml(
        f"<w:hyperlink {nsdecls('w')}><w:r><w:t>运行手册</w:t></w:r>"
        "</w:hyperlink>"
    )
    paragraph._p.append(link)
    assert _parsed(document) == [("paragraph", "详见 运行手册")]


def test_textbox_text_is_collected_exactly_once() -> None:
    """验证文本框正文被提取且仅保留一次。"""
    document = Document()
    paragraph = document.add_paragraph("锚点段落")
    text = "出口温度上限 65 ℃"
    paragraph._p.append(parse_xml(_TEXTBOX_RUN % (nsdecls("w"), text, text)))
    made = _parsed(document)
    assert made.count(("paragraph", text)) == 1


def test_the_header_and_footer_are_collected_once_per_section() -> None:
    """验证每节页眉与页脚各提取一次。"""
    document = Document()
    section = document.sections[0]
    section.header.paragraphs[0].text = "文件号 Q-01"
    section.footer.paragraphs[0].text = "受控文件"
    document.add_paragraph("正文")
    made = _parsed(document)
    assert made.count(("caption", "文件号 Q-01")) == 1
    assert made.count(("caption", "受控文件")) == 1


def test_a_document_without_a_header_gets_no_caption() -> None:
    """验证未设置页眉页脚的文档不生成额外说明块。"""
    document = Document()
    document.add_paragraph("正文")
    assert _parsed(document) == [("paragraph", "正文")]


def test_comments_are_deliberately_left_out() -> None:
    """验证文档批注不会混入解析正文。"""
    document = Document()
    paragraph = document.add_paragraph("正文")
    document.add_comment(paragraph.runs, "这一条要改成 70", author="审阅人")
    assert _parsed(document) == [("paragraph", "正文")]


def test_truncation_is_reported() -> None:
    """验证超出块数上限时显式标记截断。"""
    document = Document()
    for index in range(MAX_BLOCKS + 5):
        document.add_paragraph(f"第 {index} 行")
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    assert made.is_truncated is True
    assert len(made.blocks) == MAX_BLOCKS


def _with_picture(document: DocxDocument, width: int = 1) -> None:
    """在文档末尾插入测试图片。Args: document, width。"""
    document.paragraphs[-1].add_run().add_picture(
        BytesIO(_PNG), width=Inches(width)
    )


def test_a_picture_becomes_a_figure_block_where_it_sits() -> None:
    """验证图片在原位置生成图片块并关联图注与标题路径。"""
    document = Document()
    document.add_paragraph("第一章", style="Heading 1")
    document.add_paragraph("正文一。")
    document.add_paragraph("")
    _with_picture(document)
    document.add_paragraph("图 1 冷却水回路示意图")
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    kinds = [one.kind for one in made.blocks]
    assert kinds == ["heading", "paragraph", "figure"]
    figure = made.blocks[2]
    assert figure.text == "图 1 冷却水回路示意图"
    assert figure.figure_ref != ""
    assert figure.locator.path == ("第一章",)


def test_the_bytes_come_out_with_the_blocks() -> None:
    """验证解析结果同步返回图片原始字节与媒体类型。"""
    document = Document()
    document.add_paragraph("")
    _with_picture(document)
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    assert len(made.figures) == 1
    figure = made.figures[0]
    assert figure.content == _PNG
    assert figure.media_type == "image/png"
    assert figure.ref == made.blocks[0].figure_ref


def test_the_same_picture_used_twice_is_stored_once() -> None:
    """验证重复引用的同一图片仅保留一份字节数据。"""
    document = Document()
    document.add_paragraph("")
    _with_picture(document)
    document.add_paragraph("")
    _with_picture(document)
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    figures = [one for one in made.blocks if one.kind == "figure"]
    assert len(figures) == 2
    assert len(made.figures) == 1
    assert figures[0].figure_ref == figures[1].figure_ref


def test_a_picture_without_a_caption_still_gets_a_block() -> None:
    """验证无图注图片仍生成使用默认占位的图片块。"""
    document = Document()
    document.add_paragraph("")
    _with_picture(document)
    document.add_paragraph("这不是图注，是一段正文。")
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    assert made.blocks[0].text == NO_CAPTION


def test_the_paragraph_that_holds_the_picture_keeps_its_own_text() -> None:
    """验证包含图片的段落自身文本不作为图注重复使用。"""
    document = Document()
    document.add_paragraph("图前有字。")
    _with_picture(document)
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    assert [(one.kind, one.text) for one in made.blocks] == [
        ("paragraph", "图前有字。"),
        ("figure", NO_CAPTION),
    ]


def test_a_document_without_pictures_reports_none() -> None:
    """验证无图文档返回空图片集合。"""
    document = Document()
    document.add_paragraph("正文。")
    assert DocxParser().parse(_raw("a.docx", _saved(document))).figures == ()


def test_a_reference_that_points_at_nothing_is_skipped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证无效图片引用被跳过且不影响正文提取。Args: monkeypatch。"""
    document = Document()
    document.add_paragraph("正文。")
    document.add_paragraph("")
    _with_picture(document)
    monkeypatch.setattr(
        word, "_embedded", lambda element: ["rIdNotThere"]  # noqa: ARG005
    )
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    assert made.figures == ()
    assert [one.kind for one in made.blocks] == ["paragraph"]


def test_a_document_stuffed_with_pictures_stops_at_the_cap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证图片提取数量受上限约束。Args: monkeypatch。"""
    monkeypatch.setattr(word, "MAX_FIGURES", 1)
    document = Document()
    for at in range(3):
        document.add_paragraph("")
        document.paragraphs[-1].add_run().add_picture(
            BytesIO(_PNG if at == 0 else _OTHER_PNG), width=Inches(1)
        )
    made = DocxParser().parse(_raw("a.docx", _saved(document)))
    assert len(made.figures) == 1


def test_the_caption_paragraph_is_not_also_a_block_of_its_own() -> None:
    """验证已被图片吸收的图注段落不再重复输出为正文块。"""
    document = Document()
    document.add_paragraph("第一章", style="Heading 1")
    document.add_paragraph("正文一。")
    document.add_paragraph("")
    _with_picture(document)
    document.add_paragraph("图 1 冷却水回路示意图")
    document.add_paragraph("正文二。")
    made = DocxParser().parse(_raw("a.docx", _saved(document)))

    assert [(one.kind, one.text) for one in made.blocks] == [
        ("heading", "第一章"),
        ("paragraph", "正文一。"),
        ("figure", "图 1 冷却水回路示意图"),
        ("paragraph", "正文二。"),
    ]


def test_a_caption_like_line_with_no_figure_above_it_stays_a_paragraph() -> (
    None
):
    """验证上方无图的图注样式文本仍作为普通段落保留。"""
    document = Document()
    document.add_paragraph("图 1 这一行上面没有图")
    made = DocxParser().parse(_raw("a.docx", _saved(document)))

    assert [(one.kind, one.text) for one in made.blocks] == [
        ("paragraph", "图 1 这一行上面没有图"),
    ]

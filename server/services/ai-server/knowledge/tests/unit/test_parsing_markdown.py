"""验证 Markdown 解析的标题路径、块切分、表格展开与截断上报契约。"""

from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.parsing.markdown import (
    markdown_blocks,
)
from knowledge_server.apps.knowledge.services.parsing.text import (
    MAX_BLOCKS,
    TextParser,
)


def _blocks(body: str) -> list[tuple[str, str]]:
    """提取文本块的类型与正文列表。Args: body。"""
    return [(one.kind, one.text) for one in markdown_blocks(body, MAX_BLOCKS)]


def _parsed(name: str, body: str) -> list[tuple[str, str]]:
    """解析指定文件名的文本并返回块摘要。Args: name, body。"""
    made = TextParser().parse(
        RawItem(
            filename=name, media_type="text/plain", content=body.encode("utf-8")
        )
    )
    return [(one.kind, one.text) for one in made.blocks]


def test_atx_headings_build_a_path() -> None:
    """验证井号标题构建层级定位路径。"""
    made = markdown_blocks(
        "# 第一章\n\n## 1.1 冷却水\n\n出口温度不得高于 65 ℃\n", MAX_BLOCKS
    )
    body = made[-1]
    assert body.text == "出口温度不得高于 65 ℃"
    assert body.locator.path == ("第一章", "1.1 冷却水")


def test_setext_headings_are_headings_too() -> None:
    """验证下划线式标题同样被识别为层级标题。"""
    made = markdown_blocks(
        "第一章\n===\n\n1.1 冷却水\n---\n\n出口温度 65 ℃\n", MAX_BLOCKS
    )
    assert [(one.kind, one.level) for one in made[:2]] == [
        ("heading", 1),
        ("heading", 2),
    ]
    assert made[-1].locator.path == ("第一章", "1.1 冷却水")


def test_a_sibling_heading_pops_the_stack() -> None:
    """验证同级标题会替换当前标题路径末尾。"""
    made = markdown_blocks(
        "# 第一章\n\n## 1.1 甲\n\n## 1.2 乙\n\n正文\n", MAX_BLOCKS
    )
    assert made[-1].locator.path == ("第一章", "1.2 乙")


def test_a_shallower_heading_pops_everything_below() -> None:
    """验证更高级标题会清空其下所有子级路径。"""
    made = markdown_blocks(
        "# 一\n\n## 1.1\n\n### 1.1.1\n\n# 二\n\n正文\n", MAX_BLOCKS
    )
    assert made[-1].locator.path == ("二",)


def test_a_fenced_code_block_stays_one_block() -> None:
    """验证围栏代码块保持为单个正文块。"""
    made = _blocks("# 真标题\n\n```python\n# 这不是标题\n- 也不是列表\n```\n")
    assert made == [
        ("heading", "真标题"),
        ("paragraph", "# 这不是标题\n- 也不是列表"),
    ]


def test_an_indented_code_block_stays_one_block() -> None:
    """验证缩进代码块保持为单个正文块。"""
    made = _blocks("正文\n\n    第一行\n    第二行\n")
    assert made[-1] == ("paragraph", "第一行\n第二行")


def test_inline_markup_never_reaches_the_text() -> None:
    """验证行内格式记号不会混入提取文本。"""
    made = _blocks("看 **温度** 与 [手册](http://x/a) 里的 `set_point`。\n")
    assert made == [("paragraph", "看 温度 与 手册 里的 set_point。")]


def test_an_image_contributes_its_alt_text_once() -> None:
    """验证图片替代文本仅保留一次。"""
    assert _blocks("![温度曲线](a.png)\n") == [("paragraph", "温度曲线")]


def test_front_matter_never_becomes_content() -> None:
    """验证前置元数据不进入正文块。"""
    made = _blocks("---\ntitle: 手册\nowner: 运行部\n---\n\n# 第一章\n\n正文\n")
    assert made == [("heading", "第一章"), ("paragraph", "正文")]


def test_a_blockquote_keeps_its_text_without_the_marker() -> None:
    """验证引用块保留正文并去除引用符号。"""
    assert _blocks("> 停机前先确认阀门关闭\n") == [
        ("paragraph", "停机前先确认阀门关闭")
    ]


def test_nested_list_items_report_their_depth() -> None:
    """验证嵌套列表项输出对应层级深度。"""
    made = markdown_blocks("- 甲\n  - 甲一\n- 乙\n", MAX_BLOCKS)
    assert [(one.kind, one.text, one.level) for one in made] == [
        ("list_item", "甲", 1),
        ("list_item", "甲一", 2),
        ("list_item", "乙", 1),
    ]


def test_ordered_items_carry_their_number() -> None:
    """验证有序列表项保留序号文本。"""
    assert _blocks("1. 停泵\n2. 关阀\n3. 挂牌\n") == [
        ("list_item", "1. 停泵"),
        ("list_item", "2. 关阀"),
        ("list_item", "3. 挂牌"),
    ]


def test_a_table_folds_its_header_into_every_row() -> None:
    """验证表格数据行携带表头列名。"""
    made = markdown_blocks(
        "| 点位 | 上限 |\n| --- | --- |\n"
        "| 出口温度 | 65 |\n| 入口温度 | 40 |\n",
        MAX_BLOCKS,
    )
    assert [one.kind for one in made] == ["table_row"] * 3
    assert made[0].text == "点位 | 上限"
    assert made[1].text == "点位=出口温度 | 上限=65"
    assert (made[1].locator.sheet, made[1].locator.row) == ("表 1", 2)
    assert made[2].locator.row == 3


def test_a_table_inherits_the_heading_path() -> None:
    """验证表格块继承所在章节的标题路径。"""
    made = markdown_blocks(
        "# 一章\n\n| 列 |\n| --- |\n| 值 |\n",
        MAX_BLOCKS,
    )
    assert made[-1].locator.path == ("一章",)


def test_two_tables_get_distinct_locators() -> None:
    """验证同文档多张表格获得不同定位名。"""
    made = markdown_blocks(
        "| 甲 |\n| --- |\n| 一 |\n\n正文\n\n| 乙 |\n| --- |\n| 二 |\n",
        MAX_BLOCKS,
    )
    sheets = {one.locator.sheet for one in made if one.kind == "table_row"}
    assert sheets == {"表 1", "表 2"}


def test_html_inside_markdown_is_dropped_not_shown_raw() -> None:
    """验证内嵌 HTML 标签不会原样保留在正文中。"""
    assert _blocks("正文 <span>与标签</span>\n") == [
        ("paragraph", "正文 与标签")
    ]


def test_a_markdown_file_goes_through_the_markdown_lane() -> None:
    """验证 Markdown 后缀文件走结构化解析通道。"""
    assert _parsed("手册.md", "# 一章\n") == [("heading", "一章")]


def test_a_log_file_never_gets_markdown_structure() -> None:
    """验证日志文件按纯文本逐行解析。"""
    made = _parsed("run.log", "# 注意\n- 甲\n> 乙\n")
    assert made == [
        ("paragraph", "# 注意"),
        ("paragraph", "- 甲"),
        ("paragraph", "> 乙"),
    ]


def test_a_txt_file_never_gets_markdown_structure() -> None:
    """验证纯文本文件不按 Markdown 语法解析。"""
    made = TextParser().parse(
        RawItem(
            filename="说明.txt",
            media_type="text/plain",
            content="# 注意\n".encode(),
        )
    )
    assert [one.kind for one in made.blocks] == ["paragraph"]
    assert made.blocks[0].locator.path == ()


def test_markdown_truncation_is_reported() -> None:
    """验证超出块数上限时显式标记截断。"""
    made = TextParser().parse(
        RawItem(
            filename="a.md",
            media_type="text/plain",
            content=("行\n\n" * (MAX_BLOCKS + 10)).encode(),
        )
    )
    assert made.is_truncated is True
    assert len(made.blocks) == MAX_BLOCKS


def test_a_soft_line_break_stays_inside_one_block() -> None:
    """验证软换行合并保留在同一段落块内。"""
    assert _blocks("第一行\n第二行\n") == [("paragraph", "第一行 第二行")]


def test_an_empty_heading_never_becomes_a_block() -> None:
    """验证空标题不生成块也不污染标题路径。"""
    made = markdown_blocks("#\n\n正文\n", MAX_BLOCKS)
    assert [(one.kind, one.text) for one in made] == [("paragraph", "正文")]
    assert made[0].locator.path == ()

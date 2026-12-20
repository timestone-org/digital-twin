"""验证本地解析器分派、格式校验、受支持后缀列表与定位标签契约。"""

import pytest

from knowledge_server.apps.knowledge.services.parsing import (
    PARSERS,
    Locator,
    ParsedDocument,
    RawItem,
    UnsupportedRawItem,
    accepted_suffixes,
    parse_local,
    parser_for,
)
from knowledge_server.apps.knowledge.services.parsing.text import TextParser


def _raw(name: str, media_type: str = "") -> RawItem:
    """构造测试用原件。Args: name, media_type。"""
    return RawItem(filename=name, media_type=media_type, content=b"body")


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("a.md", "text"),
        ("A.MD", "text"),
        ("a.json", "text"),
        ("a.docx", "docx"),
        ("a.xlsx", "xlsx"),
        ("a.xlsm", "xlsx"),
        ("a.pptx", "pptx"),
    ],
)
def test_the_suffix_picks_the_parser(name: str, expected: str) -> None:
    """验证按文件后缀选择对应解析器。Args: name, expected。"""
    assert parser_for(_raw(name)).name == expected


def test_media_type_is_only_the_fallback() -> None:
    """验证解析器分派仅在无后缀时回退匹配媒体类型。"""
    docx_type = (
        "application/vnd.openxmlformats-officedocument"
        ".wordprocessingml.document"
    )
    assert parser_for(_raw("说明.md", docx_type)).name == "text"
    assert parser_for(_raw("没有后缀", docx_type)).name == "docx"


def test_an_unknown_format_raises_by_name() -> None:
    """验证未知格式抛出包含文件名的不支持错误。"""
    with pytest.raises(UnsupportedRawItem, match=r"图纸\.pdf"):
        parser_for(_raw("图纸.pdf"))


def test_the_error_lists_what_is_accepted() -> None:
    """验证格式不支持错误会列出受支持后缀。"""
    with pytest.raises(UnsupportedRawItem, match=r"\.docx"):
        parser_for(_raw("a.pdf"))


def test_pdf_needs_an_external_backend_to_show_up() -> None:
    """验证无外部后端时受支持后缀不包含 PDF。"""
    assert ".pdf" not in accepted_suffixes(())


def test_accepted_suffixes_has_no_duplicates() -> None:
    """验证受支持后缀列表不含重复项。"""
    names = accepted_suffixes(())
    assert len(names) == len(set(names))


def test_every_suffix_is_lowercase_with_a_dot() -> None:
    """验证受支持后缀均为带点的小写格式。"""
    assert all(
        one.startswith(".") and one == one.lower()
        for one in accepted_suffixes(())
    )


def test_registry_order_decides_who_wins() -> None:
    """验证多解析器命中同一格式时按注册顺序选取。"""

    greedy = TextParser(name="greedy")
    assert parser_for(_raw("a.md"), (greedy, TextParser())).name == "greedy"
    assert parser_for(_raw("a.md"), (TextParser(), greedy)).name == "text"


def test_parse_goes_through_the_same_dispatch() -> None:
    """验证本地解析入口复用统一分派逻辑。"""
    made = parse_local(
        RawItem(filename="a.md", media_type="", content=b"# title")
    )
    assert isinstance(made, ParsedDocument)
    assert made.blocks[0].kind == "heading"


def test_every_registered_parser_has_a_distinct_name() -> None:
    """验证已注册解析器名称彼此唯一。"""
    names = [one.name for one in PARSERS]
    assert len(names) == len(set(names))


@pytest.mark.parametrize(
    ("locator", "expected"),
    [
        (Locator(), ""),
        (Locator(page=12), "第 12 页"),
        (Locator(sheet="1月", row=3), "1月 · 第 3 行"),
        (Locator(path=("一章", "1.1")), "一章 > 1.1"),
        (
            Locator(sheet="表", page=2, row=5, path=("甲",)),
            "表 · 第 2 页 · 第 5 行 · 甲",
        ),
    ],
)
def test_the_locator_reads_as_one_human_sentence(
    locator: Locator, expected: str
) -> None:
    """验证定位信息格式化为可读出处文本。Args: locator, expected。"""
    assert locator.label() == expected

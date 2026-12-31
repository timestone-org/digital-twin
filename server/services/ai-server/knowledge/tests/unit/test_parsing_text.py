"""验证纯文本、HTML 与 JSON 解析、容错回退及截断上报契约。"""

from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.parsing.text import (
    MAX_BLOCKS,
    TextParser,
)


def _raw(name: str, body: str) -> RawItem:
    """构造测试用文本原件。Args: name, body。"""
    return RawItem(
        filename=name, media_type="text/plain", content=body.encode("utf-8")
    )


def test_blank_lines_never_become_blocks() -> None:
    """验证纯文本空行不会生成文本块。"""
    made = TextParser().parse(_raw("a.txt", "甲\n\n\n乙\n"))
    assert [one.text for one in made.blocks] == ["甲", "乙"]


def test_a_nameless_item_falls_back_to_plain_text() -> None:
    """验证无后缀条目回退按纯文本解析。"""
    made = TextParser().parse(_raw("没有后缀", "# 甲\n乙\n"))
    assert [one.kind for one in made.blocks] == ["paragraph", "paragraph"]


def test_html_script_and_style_are_dropped() -> None:
    """验证 HTML 解析过滤脚本与样式内容。"""
    made = TextParser().parse(
        _raw(
            "a.html",
            "<h1>标题</h1><script>alert(1)</script>"
            "<style>p{color:red}</style><p>正文</p>",
        )
    )
    texts = [one.text for one in made.blocks]
    assert texts == ["标题", "正文"]


def test_html_headings_become_a_path() -> None:
    """验证 HTML 标题构建层级定位路径。"""
    made = TextParser().parse(
        _raw("a.html", "<h1>一</h1><h2>1.1</h2><p>正文</p>")
    )
    assert made.blocks[-1].locator.path == ("一", "1.1")


def test_json_is_flattened_into_path_equals_value() -> None:
    """验证 JSON 对象展开为点分路径键值对。"""
    made = TextParser().parse(
        _raw("a.json", '{"unit": {"name": "1号机", "limit": 65}}')
    )
    texts = sorted(one.text for one in made.blocks)
    assert texts == ["unit.limit = 65", "unit.name = 1号机"]


def test_json_arrays_are_indexed() -> None:
    """验证 JSON 数组元素按索引展开。"""
    made = TextParser().parse(_raw("a.json", '{"rows": ["甲", "乙"]}'))
    assert [one.text for one in made.blocks] == [
        "rows.0 = 甲",
        "rows.1 = 乙",
    ]


def test_broken_json_falls_back_to_plain_text() -> None:
    """验证非法 JSON 回退按纯文本解析。"""
    made = TextParser().parse(_raw("a.json", "这不是 json"))
    assert made.blocks[0].text == "这不是 json"


def test_undecodable_bytes_never_fail_the_document() -> None:
    """验证包含非法编码字节时仍可完成解析。"""
    made = TextParser().parse(
        RawItem(
            filename="a.txt",
            media_type="text/plain",
            content=b"\xff\xfe" + "甲".encode(),
        )
    )
    assert made.blocks


def test_truncation_is_reported() -> None:
    """验证超出块数上限时显式标记截断。"""
    made = TextParser().parse(_raw("a.txt", "行\n" * (MAX_BLOCKS + 10)))
    assert made.is_truncated is True
    assert len(made.blocks) == MAX_BLOCKS

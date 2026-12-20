"""验证从模型正文文本中提取工具调用并清理标签的契约。"""

from llmcore.textcalls import MAX_SALVAGED, salvage

KNOWN = frozenset({"kb.read_chunk", "kb.search"})  # 允许提取的工具名集合

# 测试用工具调用文本
REAL = """根据检索结果，第一条①是核心规程，但内容太简略，需要看更多原文。

<tool_call>
<function=kb.read_chunk>
<parameter=chunk_id>
01a069c3-c4e7-7795-b862-a5cf4785e10c
</parameter>
</function>
</tool_call>"""


def test_the_xml_shaped_call_comes_back_as_a_real_call() -> None:
    """验证 XML 形态的工具调用文本可提取为结构化调用。"""
    made = salvage(REAL, KNOWN)

    assert len(made.calls) == 1
    assert made.calls[0].name == "kb.read_chunk"
    assert made.calls[0].arguments == {
        "chunk_id": "01a069c3-c4e7-7795-b862-a5cf4785e10c"
    }


def test_the_block_is_taken_out_of_the_text() -> None:
    """验证已提取的工具调用块会从剩余正文中移除。"""
    made = salvage(REAL, KNOWN)

    assert "<tool_call>" not in made.text
    assert "kb.read_chunk" not in made.text
    assert made.text.startswith("根据检索结果")


def test_an_unclosed_block_is_taken_out_too() -> None:
    """验证未闭合的工具调用标签片段也会从正文中移除。"""
    made = salvage(f"{REAL}\n\n<tool_call>\n<function=kb.search>", KNOWN)

    assert "<tool_call>" not in made.text
    assert len(made.calls) == 1


def test_the_json_shaped_block_is_understood_as_well() -> None:
    """验证 JSON 形态的工具调用块也可正确提取。"""
    body = (
        '<tool_call>{"name": "kb.search", '
        '"arguments": {"query": "冷却水"}}</tool_call>'
    )

    made = salvage(body, KNOWN)

    assert len(made.calls) == 1
    assert made.calls[0].arguments == {"query": "冷却水"}


def test_numbers_keep_being_numbers() -> None:
    """验证提取出的数值型工具参数保持数字类型。"""
    body = (
        "<tool_call><function=kb.search>"
        "<parameter=query>冷却水</parameter>"
        "<parameter=limit>5</parameter>"
        "</function></tool_call>"
    )

    made = salvage(body, KNOWN)

    assert made.calls[0].arguments == {"query": "冷却水", "limit": 5}


def test_a_name_that_was_never_offered_is_not_salvaged() -> None:
    """验证不在允许集合内的工具名不会被提取且保留原文。"""
    body = (
        "<tool_call><function=shell.run>"
        "<parameter=cmd>rm -rf /</parameter>"
        "</function></tool_call>"
    )

    made = salvage(body, KNOWN)

    assert made.calls == ()
    assert made.text == body


def test_no_tools_were_offered_means_nothing_is_salvaged() -> None:
    """验证允许集合为空时不提取任何工具调用。"""
    assert salvage(REAL, frozenset()).calls == ()


def test_plain_prose_is_left_alone() -> None:
    """验证普通文本中提及工具名时不会被误提取且保持原文。"""
    made = salvage("我本来想调 kb.search，但资料里已经有了。", KNOWN)

    assert made.calls == ()
    assert made.text == "我本来想调 kb.search，但资料里已经有了。"


def test_several_blocks_all_come_back_in_order() -> None:
    """验证多个工具调用块按出现顺序提取并保留中间正文。"""
    body = (
        "<tool_call><function=kb.search>"
        "<parameter=query>甲</parameter></function></tool_call>"
        "中间说了句话"
        "<tool_call><function=kb.search>"
        "<parameter=query>乙</parameter></function></tool_call>"
    )

    made = salvage(body, KNOWN)

    assert [one.arguments["query"] for one in made.calls] == ["甲", "乙"]
    assert made.text == "中间说了句话"


def test_a_runaway_repeat_is_capped() -> None:
    """验证重复出现的工具调用提取数量受上限约束。"""
    one = (
        "<tool_call><function=kb.search>"
        "<parameter=query>甲</parameter></function></tool_call>"
    )

    made = salvage(one * (MAX_SALVAGED + 5), KNOWN)

    assert len(made.calls) == MAX_SALVAGED

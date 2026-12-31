"""验证订阅通道工具名双向转换及不原地篡改原始数据的契约。"""

import re

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from llmcore.codex import wire_names
from llmcore.testing import asks

ENDPOINT_PATTERN = re.compile(r"^[a-zA-Z0-9_-]+$")  # 端点允许的工具名格式
NAMES = ("points.search", "kb.read_chunk", "dashboard.capture")  # 示例工具名


def test_a_dotted_name_survives_the_round_trip() -> None:
    """验证点分工具名往返转换后与原名一致。"""
    for name in NAMES:
        assert wire_names.from_wire(wire_names.to_wire(name)) == name


def test_a_wired_name_is_acceptable_to_the_endpoint() -> None:
    """验证转换后的工具名满足端点命名约束。"""
    for name in NAMES:
        assert ENDPOINT_PATTERN.fullmatch(wire_names.to_wire(name))


def test_the_tool_declarations_go_out_dotless() -> None:
    """验证工具声明输出去点号且不修改原声明。"""
    schemas = [
        {"type": "function", "function": {"name": name}} for name in NAMES
    ]
    wired = wire_names.wired_tools(schemas)
    for one in wired:
        assert isinstance(one, dict)
        assert ENDPOINT_PATTERN.fullmatch(one["function"]["name"])
    assert schemas[0]["function"]["name"] == NAMES[0]


def test_the_history_calls_go_out_dotless_too() -> None:
    """验证历史工具调用消息输出改名且不修改原消息。"""
    history = [
        HumanMessage(content="你好"),
        asks("points.search", "c1", keyword="温度"),
        ToolMessage(content="[]", tool_call_id="c1"),
    ]
    wired = wire_names.wired_messages(history)
    said = wired[1]
    assert isinstance(said, AIMessage)
    assert said.tool_calls[0]["name"] == "points__search"
    original = history[1]
    assert isinstance(original, AIMessage)
    assert original.tool_calls[0]["name"] == "points.search"


def test_the_reply_comes_back_with_the_canonical_names() -> None:
    """验证回复中的工具名还原为规范名。"""
    reply = asks("points__search", "c1", keyword="温度")
    assert wire_names.restored(reply).tool_calls[0]["name"] == "points.search"


def test_a_reply_without_tool_calls_is_left_alone() -> None:
    """验证无工具调用的回复原样返回。"""
    reply = AIMessage(content="好")
    assert wire_names.restored(reply) is reply


def test_content_function_call_blocks_are_rewritten_both_ways() -> None:
    """验证内容块中的工具调用项与调用列表双向同步改名。"""
    reply = AIMessage(
        content=[
            {"type": "output_text", "text": "先检索"},
            {
                "type": "function_call",
                "id": "fc_1",
                "call_id": "c1",
                "name": "points__search",
                "arguments": '{"keyword":"温度"}',
                "status": "completed",
            },
        ],
        tool_calls=[
            {
                "type": "tool_call",
                "id": "c1",
                "name": "points__search",
                "args": {"keyword": "温度"},
            }
        ],
    )
    canonical = wire_names.restored(reply)
    assert canonical.tool_calls[0]["name"] == "points.search"
    assert isinstance(canonical.content, list)
    fc_block = canonical.content[1]
    assert isinstance(fc_block, dict)
    assert fc_block["name"] == "points.search"

    wired = wire_names.wired_messages([canonical])[0]
    assert isinstance(wired, AIMessage)
    assert wired.tool_calls[0]["name"] == "points__search"
    assert isinstance(wired.content, list)
    wired_fc = wired.content[1]
    assert isinstance(wired_fc, dict)
    assert wired_fc["name"] == "points__search"


def test_wired_messages_rewrites_content_only_dotted_function_call() -> None:
    """验证仅在内容块中出现的点分工具调用也可双向改名。"""
    historical = AIMessage(
        content=[
            {
                "type": "function_call",
                "call_id": "c1",
                "name": "points.search",
                "arguments": "{}",
            }
        ],
        tool_calls=[],
    )
    wired = wire_names.wired_messages([historical])[0]
    assert isinstance(wired, AIMessage)
    assert isinstance(wired.content, list)
    block = wired.content[0]
    assert isinstance(block, dict)
    assert block["name"] == "points__search"

    plain = AIMessage(content="纯文本")
    assert wire_names.wired_messages([plain])[0] is plain

    restored_content_only = wire_names.restored(wired)
    assert isinstance(restored_content_only.content, list)
    restored_block = restored_content_only.content[0]
    assert isinstance(restored_block, dict)
    assert restored_block["name"] == "points.search"

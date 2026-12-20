"""验证本服务声明的工具名在传输格式转换后可逆且符合端点规则。"""

import re

from ai_assistant.apps.chat.services.tools.specs import TOOL_SPECS
from llmcore.codex import wire_names
from llmcore.tools.shapes import openai_schema

# 目标端点允许的工具名格式
ENDPOINT_PATTERN = re.compile(r"^[a-zA-Z0-9_-]+$")


def test_every_declared_tool_name_survives_the_round_trip() -> None:
    """验证所有已声明工具名往返转换后保持不变。"""
    for spec in TOOL_SPECS:
        assert wire_names.from_wire(wire_names.to_wire(spec.name)) == spec.name


def test_every_declared_tool_name_is_acceptable_to_the_endpoint() -> None:
    """验证所有已声明工具名转换后均满足端点命名约束。"""
    for spec in TOOL_SPECS:
        assert ENDPOINT_PATTERN.fullmatch(wire_names.to_wire(spec.name))


def test_the_declarations_this_service_sends_go_out_dotless() -> None:
    """验证对外发送的工具声明不含点号且不会修改原声明。"""
    schemas = [openai_schema(spec) for spec in TOOL_SPECS[:3]]
    for one in wire_names.wired_tools(schemas):
        assert isinstance(one, dict)
        assert ENDPOINT_PATTERN.fullmatch(one["function"]["name"])
    assert schemas[0]["function"]["name"] == TOOL_SPECS[0].name

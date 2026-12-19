"""知识库对话 `user.ask` 工具独占声明与描述一致性单测（BUG-190）。"""

from knowledge_server.apps.chat.services.tools.client import (
    ASK_SPEC,
    ASK_TOOL,
    ClientTools,
)
from llmcore.tools.execution import describe_tool


def test_knowledge_user_ask_is_exclusive_in_spec_and_tool_describe() -> None:
    """`user.ask` 必须声明独占，防止同批服务端工具在用户答复前提前执行。"""
    assert ASK_SPEC.is_exclusive is True
    described = describe_tool(ClientTools().specs(), ASK_TOOL)
    assert described["is_exclusive"] is True
    assert described["runs_on"] == "client"

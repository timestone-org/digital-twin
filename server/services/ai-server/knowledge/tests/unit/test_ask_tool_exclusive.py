"""验证知识库对话 `user.ask` 工具独占声明与描述一致性契约。"""

from knowledge_server.apps.chat.services.tools.client import (
    ASK_SPEC,
    ASK_TOOL,
    ClientTools,
)
from llmcore.tools.execution import describe_tool


def test_knowledge_user_ask_is_exclusive_in_spec_and_tool_describe() -> None:
    """验证 `user.ask` 在规格与工具描述中均声明为独占客户端工具。"""
    assert ASK_SPEC.is_exclusive is True
    described = describe_tool(ClientTools().specs(), ASK_TOOL)
    assert described["is_exclusive"] is True
    assert described["runs_on"] == "client"

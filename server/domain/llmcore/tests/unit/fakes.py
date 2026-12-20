"""提供 llmcore 单元测试使用的协议替身与构造辅助。"""

from collections.abc import Sequence
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.tools import BaseTool

from llmcore.deltas import DeltaSink
from llmcore.ports import ModelChoice


def tool_call(
    name: str, arguments: dict[str, Any], call_id: str
) -> dict[str, Any]:
    """构造标准工具调用消息结构。

    Args: name, arguments, call_id。
    """
    return {"name": name, "args": arguments, "id": call_id, "type": "tool_call"}


class ScriptedResponder:
    """按预设序列返回回复的测试应答器。"""

    def __init__(self, replies: Sequence[AIMessage]) -> None:
        """初始化预设回复序列与调用记录。

        Args: replies。
        """
        self._replies = list(replies)
        self.asked: list[list[BaseMessage]] = []
        self.tools_seen: list[int] = []

    async def respond(
        self,
        *,
        choice: ModelChoice,
        messages: list[BaseMessage],
        tools: Sequence[dict[str, Any] | BaseTool],
        on_delta: DeltaSink | None = None,
    ) -> AIMessage:
        """按序返回下一条预设回复并在耗尽时失败。

        Args: choice, messages, tools, on_delta。
        """
        del choice
        self.asked.append(list(messages))
        self.tools_seen.append(len(tools))
        if not self._replies:
            raise AssertionError("模型被多问了一次——剧本已经用完")
        reply = self._replies.pop(0)
        if on_delta is not None and isinstance(reply.content, str):
            on_delta("text", reply.content)
        return reply

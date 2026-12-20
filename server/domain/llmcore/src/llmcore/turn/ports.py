"""定义回合层调用模型补全的扩展协议。"""

from collections.abc import Sequence
from typing import Any, Protocol, runtime_checkable

from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.tools import BaseTool

from llmcore.deltas import DeltaSink
from llmcore.ports import ModelChoice


@runtime_checkable
class Responder(Protocol):
    """定义回合循环所需的单次模型补全接口。"""

    async def respond(
        self,
        *,
        choice: ModelChoice,
        messages: list[BaseMessage],
        tools: Sequence[dict[str, Any] | BaseTool],
        on_delta: DeltaSink | None = None,
    ) -> AIMessage:
        """执行一次模型补全请求。

        Args: choice, messages, tools, on_delta。
        """
        ...

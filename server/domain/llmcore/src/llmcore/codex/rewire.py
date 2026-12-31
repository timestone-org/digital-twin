"""提供订阅账号工具名与消息调用名的双向改写钩子。"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass

from langchain_core.messages import AIMessage, BaseMessage

from llmcore.codex import wire_names
from llmcore.codex.wire_names import ToolDecl
from llmcore.ports import ModelChoice

# 判断档位名是否属于订阅账号
IsCodex = Callable[[str], bool]


@dataclass(frozen=True)
class CodexRewire:
    """对订阅账号调用执行出站与入站工具名改写。"""

    is_codex: IsCodex

    def applies(self, choice: ModelChoice) -> bool:
        """判断本次模型选择是否需要执行工具名改写。

        Args: choice。
        """
        return self.is_codex(choice.profile)

    def outbound(
        self, tools: Sequence[ToolDecl], messages: list[BaseMessage]
    ) -> tuple[list[ToolDecl], list[BaseMessage]]:
        """在请求发出前将工具声明与历史消息中的工具名转换为线形名称。

        Args: tools, messages。
        """
        return (
            wire_names.wired_tools(tools),
            wire_names.wired_messages(messages),
        )

    def inbound(self, reply: AIMessage) -> AIMessage:
        """在收到响应后将工具调用名还原为规范名称。

        Args: reply。
        """
        return wire_names.restored(reply)

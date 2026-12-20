"""提供订阅账号工具名在规范名称与线形名称之间的双向转换能力。"""

from collections.abc import Sequence
from typing import Any, cast

from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.tools import BaseTool

from llmcore.tools.names import rename_function_call_blocks

WIRE_DOT = "__"  # 线形名称中的点号替身
_DOT = "."  # 规范名称分隔符

_FUNCTION = "function"  # 函数声明键名
_NAME = "name"  # 工具名称键名

ToolDecl = dict[str, Any] | BaseTool


def to_wire(name: str) -> str:
    """将规范工具名转换为线形名称。

    Args: name。
    """
    return name.replace(_DOT, WIRE_DOT)


def from_wire(name: str) -> str:
    """将线形工具名还原为规范名称。

    Args: name。
    """
    return name.replace(WIRE_DOT, _DOT)


def wired_tools(tools: Sequence[ToolDecl]) -> list[ToolDecl]:
    """将工具声明列表中的工具名转换为线形名称。

    Args: tools。
    """
    return [_wired_decl(one) for one in tools]


def wired_messages(messages: Sequence[BaseMessage]) -> list[BaseMessage]:
    """将消息列表中的历史工具调用名转换为线形名称。

    Args: messages。
    """
    return [_wired_message(one) for one in messages]


def restored(reply: AIMessage) -> AIMessage:
    """将响应消息中的工具调用名还原为规范名称。

    Args: reply。
    """
    renamed_calls = (
        [{**call, _NAME: from_wire(call[_NAME])} for call in reply.tool_calls]
        if reply.tool_calls
        else None
    )
    renamed_content = rename_function_call_blocks(reply.content, from_wire)
    if renamed_calls is None and renamed_content is None:
        return reply
    updates: dict[str, object] = {}
    if renamed_calls is not None:
        updates["tool_calls"] = renamed_calls
    if renamed_content is not None:
        updates["content"] = renamed_content
    return reply.model_copy(update=updates)


def _wired_decl(tool: ToolDecl) -> ToolDecl:
    """转换单条工具声明中的名称为线形名称。

    Args: tool。
    """
    if not isinstance(tool, dict):
        return tool
    inner = tool.get(_FUNCTION)
    if isinstance(inner, dict):
        nested = cast("dict[str, Any]", inner)
        renamed = {**nested, _NAME: to_wire(str(nested[_NAME]))}
        return {**tool, _FUNCTION: renamed}
    if _NAME in tool:
        return {**tool, _NAME: to_wire(str(tool[_NAME]))}
    return tool


def _wired_message(message: BaseMessage) -> BaseMessage:
    """转换单条消息中的工具调用名为线形名称。

    Args: message。
    """
    if not isinstance(message, AIMessage):
        return message
    renamed_calls = (
        [{**call, _NAME: to_wire(call[_NAME])} for call in message.tool_calls]
        if message.tool_calls
        else None
    )
    renamed_content = rename_function_call_blocks(message.content, to_wire)
    if renamed_calls is None and renamed_content is None:
        return message
    updates: dict[str, object] = {}
    if renamed_calls is not None:
        updates["tool_calls"] = renamed_calls
    if renamed_content is not None:
        updates["content"] = renamed_content
    return message.model_copy(update=updates)

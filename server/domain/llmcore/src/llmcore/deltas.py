"""定义模型流式输出的文本与思考增量通道及提取分发函数。"""

from collections.abc import Callable
from typing import Literal, cast

from langchain_core.messages import BaseMessage

DeltaChannel = Literal["text", "reasoning"]  # 增量输出通道

DeltaSink = Callable[[DeltaChannel, str], None]  # 增量输出回调

REASONING_KEY = "reasoning_content"  # 思考内容字段名

_REASONING_BLOCK = "reasoning"  # 思考内容块类型
_SUMMARY = "summary"  # 思考摘要列表字段
_SUMMARY_TEXT = "summary_text"  # 思考摘要文本块类型
_TEXT_BLOCK = "text"  # 文本内容块类型
_TEXT = "text"  # 文本内容字段
_TYPE = "type"  # 内容块类型字段


def text_of(message: BaseMessage) -> str:
    """提取消息增量中的正文文本。

    Args: message。
    """
    content = message.content
    if isinstance(content, str):
        return content
    parts = [_part_text(one) for one in cast("list[object]", content)]
    return "".join(parts)


def reasoning_of(message: BaseMessage) -> str:
    """提取消息增量中的思考内容。

    Args: message。
    """
    given = message.additional_kwargs.get(REASONING_KEY)
    if isinstance(given, str) and given:
        return given
    return _summarized(message.content)


def _summarized(content: str | list[str | dict[str, object]]) -> str:
    """合并内容块列表中的思考摘要文本。

    Args: content。
    """
    if isinstance(content, str):
        return ""
    parts = [_block_summary(one) for one in cast("list[object]", content)]
    return "".join(parts)


def _block_summary(block: object) -> str:
    """提取单个内容块中的思考摘要文本。

    Args: block。
    """
    if not isinstance(block, dict):
        return ""
    body = cast("dict[str, object]", block)
    if body.get(_TYPE) != _REASONING_BLOCK:
        return ""
    listed = body.get(_SUMMARY)
    if not isinstance(listed, list):
        return ""
    return "".join(_summary_text(one) for one in cast("list[object]", listed))


def _summary_text(part: object) -> str:
    """提取单个摘要块中的文本。

    Args: part。
    """
    if not isinstance(part, dict):
        return ""
    body = cast("dict[str, object]", part)
    if body.get(_TYPE) != _SUMMARY_TEXT:
        return ""
    return str(body.get(_TEXT) or "")


def emit(message: BaseMessage, sink: DeltaSink) -> None:
    """将消息增量中的思考与正文文本分发至回调。

    Args: message, sink。
    """
    thought = reasoning_of(message)
    if thought:
        sink("reasoning", thought)
    said = text_of(message)
    if said:
        sink("text", said)


def _part_text(part: object) -> str:
    """提取单个内容块中的正文文本。

    Args: part。
    """
    if isinstance(part, str):
        return part
    if isinstance(part, dict):
        body = cast("dict[str, object]", part)
        if body.get(_TYPE) != _TEXT_BLOCK:
            return ""
        return str(body.get(_TEXT) or "")
    return ""

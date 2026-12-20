"""提供历史消息记录与模型消息之间的转换、窗口切分与完整性补齐能力。"""

from collections.abc import Sequence
from math import ceil
from typing import Any, cast

from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    ToolMessage,
)
from langchain_core.messages.tool import ToolCall

from llmcore.memory.ports import HistoryRow

IMAGE_PLACEHOLDER = "[图片]"  # 历史图片占位文本
# 视为图片的内容块类型集合
IMAGE_BLOCK_TYPES = frozenset({"image", "image_url", "input_image"})
DEFAULT_DROP_STEP = 10  # 窗口默认步进脱落条数
MAX_RETAINED_REQUESTS = 40  # 最多补回的用户请求条数
MAX_RETAINED_REQUEST_CHARS = 12_000  # 补回用户请求的字符上限

_USER = "user"  # 用户角色标识
_ASSISTANT = "assistant"  # 助手角色标识
_TOOL = "tool"  # 工具角色标识

NO_REPLY_TEXT = "失败：这一步没有回执（上一轮被中断了）"  # 缺失回执占位文本


def to_content(message: BaseMessage) -> tuple[str, dict[str, Any]]:
    """将模型消息转换为持久化角色与内容字典。

    Args: message。
    """
    if isinstance(message, AIMessage):
        return _ASSISTANT, {
            "text": _text_of(message),
            "tool_calls": list(message.tool_calls),
        }
    if isinstance(message, ToolMessage):
        return _TOOL, {
            "tool_call_id": message.tool_call_id,
            "text": _text_of(message),
        }
    return _USER, {"text": _text_of(message)}


def to_message(row: HistoryRow) -> BaseMessage:
    """将持久化历史记录还原为模型消息。

    Args: row。
    """
    body = row.content_json
    text = str(body.get("text") or "")
    if row.role == _ASSISTANT:
        return AIMessage(content=text, tool_calls=_calls_of(body))
    if row.role == _TOOL:
        return ToolMessage(
            content=text, tool_call_id=str(body.get("tool_call_id") or "")
        )
    return HumanMessage(content=text)


def replay(rows: Sequence[HistoryRow]) -> list[BaseMessage]:
    """按序号将历史记录还原为模型消息列表。

    Args: rows。
    """
    return [to_message(row) for row in sorted(rows, key=lambda one: one.seq)]


def split(
    rows: Sequence[HistoryRow],
    limit: int,
    step: int = DEFAULT_DROP_STEP,
) -> tuple[list[HistoryRow], list[HistoryRow]]:
    """按步进方式将历史记录划分为折叠区与窗口区。

    Args: rows, limit, step。
    """
    ordered = sorted(rows, key=lambda one: one.seq)
    overflow = max(0, len(ordered) - limit)
    floor = max(limit - step, 1)
    drop = min(ceil(overflow / step) * step, max(0, len(ordered) - floor))
    orphans = 0
    recent = ordered[drop:]
    while orphans < len(recent) and recent[orphans].role == _TOOL:
        orphans += 1
    cut = drop + orphans
    return ordered[:cut], ordered[cut:]


def window(
    rows: Sequence[HistoryRow],
    limit: int,
    step: int = DEFAULT_DROP_STEP,
) -> list[HistoryRow]:
    """获取最近窗口内的历史记录。

    Args: rows, limit, step。
    """
    return split(rows, limit, step)[1]


def with_user_requests(
    rows: Sequence[HistoryRow], messages: Sequence[BaseMessage]
) -> list[BaseMessage]:
    """将独立保留的用户请求按时间顺序补回消息列表。

    Args: rows, messages。
    """
    requests = [
        text
        for row in sorted(rows, key=lambda one: one.seq, reverse=True)
        if (text := _request_text(row))
    ][:MAX_RETAINED_REQUESTS]
    retained: list[BaseMessage] = []
    remaining = MAX_RETAINED_REQUEST_CHARS
    for index, text in enumerate(requests):
        if any(
            isinstance(one, HumanMessage) and one.content == text
            for one in messages
        ):
            continue
        if len(text) > remaining and index > 0:
            break
        retained.append(HumanMessage(content=text))
        remaining -= len(text)
        if remaining <= 0:
            break
    return [*reversed(retained), *messages]


def _request_text(row: HistoryRow) -> str:
    """提取历史记录中非空的用户请求文本。

    Args: row。
    """
    text = str(row.content_json.get("text") or "")
    if row.role != _USER or not text.replace(IMAGE_PLACEHOLDER, "").strip():
        return ""
    return text


def fitted(
    messages: Sequence[BaseMessage], budget_chars: int
) -> list[BaseMessage]:
    """按字符预算裁减最旧历史消息并保持工具调用结构有效。

    Args: messages, budget_chars。
    """
    if budget_chars <= 0:
        return list(messages)
    kept = list(messages)
    total = sum(sized(one) for one in kept)
    while kept and total > budget_chars:
        total -= sized(kept.pop(0))
    while kept and isinstance(kept[0], ToolMessage):
        kept.pop(0)
    return kept


def sized(message: BaseMessage) -> int:
    """估算单条消息的字符占用量。

    Args: message。
    """
    body = len(_text_of(message))
    if isinstance(message, AIMessage):
        body += sum(
            len(str(call.get("args") or "")) for call in message.tool_calls
        )
    return body


def _text_of(message: BaseMessage) -> str:
    """提取消息中的持久化文本表示。

    Args: message。
    """
    content = message.content
    if isinstance(content, str):
        return content
    parts = [_part_text(one) for one in cast("list[object]", content)]
    return " ".join(one for one in parts if one)


def _part_text(part: object) -> str:
    """将单个内容块转换为持久化文本或占位符。

    Args: part。
    """
    if isinstance(part, str):
        return part
    if not isinstance(part, dict):
        return ""
    body = cast("dict[str, object]", part)
    kind = body.get("type")
    if kind == "text":
        return str(body.get("text") or "")
    return IMAGE_PLACEHOLDER if kind in IMAGE_BLOCK_TYPES else ""


def _calls_of(body: dict[str, Any]) -> list[ToolCall]:
    """从持久化内容字典中提取工具调用列表。

    Args: body。
    """
    calls = body.get("tool_calls")
    if not isinstance(calls, list):
        return []
    return [cast("ToolCall", item) for item in cast("list[object]", calls)]


def unanswered(messages: list[BaseMessage]) -> tuple[str, ...]:
    """按顺序返回尚未收到回执的工具调用标识。

    Args: messages。
    """
    asked: list[str] = []
    for message in messages:
        if isinstance(message, AIMessage):
            asked.extend(
                str(call.get("id") or "") for call in message.tool_calls
            )
        elif isinstance(message, ToolMessage):
            given = message.tool_call_id
            if given in asked:
                asked.remove(given)
    return tuple(one for one in asked if one)


def fillers(call_ids: tuple[str, ...]) -> list[BaseMessage]:
    """为缺失回执的工具调用生成占位失败消息。

    Args: call_ids。
    """
    return [
        ToolMessage(content=NO_REPLY_TEXT, tool_call_id=one) for one in call_ids
    ]

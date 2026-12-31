"""上下文容量估算与安全切分工具。"""

import json
from collections.abc import Sequence
from math import ceil
from typing import Any

from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.tools import BaseTool
from langchain_core.utils.function_calling import convert_to_openai_tool

from ai_assistant.apps.chat.services.context_tags import (
    CURRENT_REQUEST_SLOT,
    IMAGE_CALL_ID,
    STATE_SLOT,
)
from llmcore.memory import HistoryRow, Summary, history

ASCII_MAX = 127  # ASCII 字符码点上限
MIN_RECENT_MESSAGES = 2  # 裁剪后至少保留的近期消息数


def text_tokens(text: str) -> int:
    """估算文本占用的 token 数。

    Args: text。
    """
    non_ascii = sum(ord(char) > ASCII_MAX for char in text)
    return non_ascii + ceil((len(text) - non_ascii) / 3)


def tokens_of(
    messages: Sequence[BaseMessage],
    tools: Sequence[dict[str, Any] | BaseTool] = (),
) -> int:
    """估算消息列表与工具声明的总 token 数。

    Args: messages, tools。
    """
    declarations = [
        tool if isinstance(tool, dict) else convert_to_openai_tool(tool)
        for tool in tools
    ]
    return text_tokens(
        json.dumps(declarations, ensure_ascii=False, default=str)
    ) + sum(_message_tokens(message) for message in messages)


def _message_tokens(message: BaseMessage) -> int:
    """估算单条消息占用的 token 数。

    Args: message。
    """
    if isinstance(message.content, str):
        total = text_tokens(message.content)
    else:
        total = sum(_block_tokens(block) for block in message.content)
    if isinstance(message, AIMessage):
        total += text_tokens(json.dumps(message.tool_calls, ensure_ascii=False))
    return total + 8


def _block_tokens(block: str | dict[str, Any]) -> int:
    """估算单个消息内容块占用的 token 数。

    Args: block。
    """
    if isinstance(block, str):
        return text_tokens(block)
    if block.get("type") in history.IMAGE_BLOCK_TYPES:
        return 4096
    return text_tokens(json.dumps(block, ensure_ascii=False, default=str))


def split_messages(
    messages: Sequence[BaseMessage], target: int, pinned_text: str | None
) -> tuple[list[BaseMessage], list[BaseMessage]]:
    """按目标容量将消息切分为可折叠部分与保留部分。

    Args: messages, target, pinned_text。
    """
    pinned = [
        message
        for message in messages
        if isinstance(message, SystemMessage)
        or _matches_request(message, pinned_text)
        or message.additional_kwargs.get(STATE_SLOT)
        or message.additional_kwargs.get(CURRENT_REQUEST_SLOT)
    ]
    protected = {id(message) for message in pinned}
    candidates = [
        message for message in messages if id(message) not in protected
    ]
    cut = 0
    while (
        cut < max(0, len(candidates) - MIN_RECENT_MESSAGES)
        and tokens_of([*pinned, *candidates[cut:]]) > target
    ):
        boundary = _next_boundary(candidates, cut)
        if boundary >= len(candidates):
            break
        cut = boundary
    dropped = candidates[:cut]
    kept_ids = protected | {id(message) for message in candidates[cut:]}
    return dropped, [message for message in messages if id(message) in kept_ids]


def required_messages(
    messages: Sequence[BaseMessage], pinned_text: str | None
) -> list[BaseMessage]:
    """筛选当前轮次不可裁剪的必需消息。

    Args: messages, pinned_text。
    """
    kept: set[int] = set()
    pending: set[str] = set()
    group: set[int] = set()
    for message in messages:
        if isinstance(message, SystemMessage) or message.additional_kwargs.get(
            STATE_SLOT
        ):
            kept.add(id(message))
            continue
        if _matches_request(
            message, pinned_text
        ) or message.additional_kwargs.get(CURRENT_REQUEST_SLOT):
            kept.add(id(message))
            group.clear()
            pending.clear()
            continue
        if isinstance(message, AIMessage):
            pending = {str(call["id"]) for call in message.tool_calls}
            group = {id(message)} if pending else set()
            continue
        if (
            isinstance(message, ToolMessage) and message.tool_call_id in pending
        ) or message.additional_kwargs.get(IMAGE_CALL_ID) in pending:
            group.add(id(message))
    if pinned_text is None:
        kept.update(_latest_request_id(messages))
    protected = kept | group
    return [message for message in messages if id(message) in protected]


def _latest_request_id(messages: Sequence[BaseMessage]) -> set[int]:
    """查找最近一条用户请求消息的标识。

    Args: messages。
    """
    for message in reversed(messages):
        if (
            isinstance(message, HumanMessage)
            and not message.additional_kwargs.get(STATE_SLOT)
            and IMAGE_CALL_ID not in message.additional_kwargs
        ):
            return {id(message)}
    return set()


def _next_boundary(candidates: Sequence[BaseMessage], cut: int) -> int:
    """计算不拆分关联工具调用的下一个切分位置。

    Args: candidates, cut。
    """
    boundary = cut + 1
    while boundary < len(candidates) and (
        isinstance(candidates[boundary], ToolMessage)
        or IMAGE_CALL_ID in candidates[boundary].additional_kwargs
    ):
        boundary += 1
    return boundary


def rows_of(messages: Sequence[BaseMessage], start: int) -> list[HistoryRow]:
    """将消息序列转换为摘要输入历史行。

    Args: messages, start。
    """
    rows: list[HistoryRow] = []
    for seq, message in enumerate(messages, start=start):
        role, body = history.to_content(message)
        if isinstance(message, ToolMessage):
            role = "assistant"
            body = {"text": f"工具实际回执（只保留事实与标识）：{body['text']}"}
        rows.append(HistoryRow(role=role, seq=seq, content_json=body))
    return rows


def _matches_request(message: BaseMessage, text: str | None) -> bool:
    """判断消息是否匹配当前用户请求文本。

    Args: message, text。
    """
    if not isinstance(message, HumanMessage) or text is None:
        return False
    if isinstance(message.content, str):
        return message.content == text
    return any(
        isinstance(block, dict) and block.get("text") == text
        for block in message.content
    )


def bounded_fold(
    rows: Sequence[HistoryRow], previous: Summary | None, max_tokens: int
) -> tuple[list[HistoryRow], Summary | None]:
    """生成受容量上限约束的待折叠输入与既有摘要。

    Args: rows, previous, max_tokens。
    """
    edge = previous.through_seq if previous is not None else 0
    fresh = [row for row in rows if row.seq >= edge]
    allowance = max(1, int(max_tokens * 0.35) // max(1, len(fresh)))
    bounded = [
        HistoryRow(
            role="assistant" if row.role == "tool" else row.role,
            seq=row.seq,
            content_json={
                **row.content_json,
                "text": _excerpt(_fold_text(row), allowance),
            },
        )
        for row in fresh
    ]
    if previous is not None and len(previous.text) > int(max_tokens * 0.2):
        previous = Summary(
            through_seq=previous.through_seq,
            model=previous.model,
            text=_excerpt(previous.text, int(max_tokens * 0.2)),
        )
    return bounded, previous


def _fold_text(row: HistoryRow) -> str:
    """提取用于摘要折叠的单条历史文本。

    Args: row。
    """
    text = str(row.content_json.get("text") or "")
    return (
        f"工具实际回执（只保留事实与标识）：{text}"
        if row.role == "tool"
        else text
    )


def _excerpt(text: str, limit: int) -> str:
    """按字符上限截断文本并保留首尾摘要。

    Args: text, limit。
    """
    if len(text) <= limit:
        return text
    half = max(1, limit // 2)
    return f"{text[:half]}\n[中间内容已省略]\n{text[-half:]}"

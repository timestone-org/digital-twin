"""提供模型回传工具名别名恢复与函数调用内容块同步能力。"""

from collections.abc import Callable
from typing import Any

from langchain_core.messages import AIMessage
from langchain_core.messages.tool import ToolCall

from lib.logging import get_logger

_logger = get_logger("chat.turn")

ContentPart = str | dict[Any, Any]


def filter_function_call_blocks(
    content: str | list[ContentPart],
    keep_call_id: str | None,
) -> list[ContentPart] | None:
    """仅保留匹配指定调用标识的函数调用内容块。Args: content, keep_call_id。"""
    if not isinstance(content, list):
        return None
    kept: list[ContentPart] = []
    changed = False
    for block in content:
        if (
            isinstance(block, dict)
            and block.get("type") == "function_call"
            and block.get("call_id") != keep_call_id
        ):
            changed = True
            continue
        kept.append(block)
    return kept if changed else None


def rename_function_call_blocks(
    content: str | list[ContentPart],
    rename: Callable[[str], str],
) -> list[ContentPart] | None:
    """按映射规则同步重命名函数调用内容块中的工具名。Args: content, rename。"""
    if not isinstance(content, list):
        return None
    updated: list[ContentPart] = []
    changed = False
    for block in content:
        if isinstance(block, dict) and block.get("type") == "function_call":
            raw_name = block.get("name")
            if isinstance(raw_name, str):
                target = rename(raw_name)
                if target != raw_name:
                    updated.append({**block, "name": target})
                    changed = True
                    continue
        updated.append(block)
    return updated if changed else None


def restore_offered_aliases(
    reply: AIMessage, offered: frozenset[str]
) -> AIMessage:
    """将回传的工具名别名恢复为本轮提供的规范名称。Args: reply, offered。"""
    if not reply.tool_calls:
        return reply
    aliases: dict[str, str] = {}
    collisions: set[str] = set()
    for canonical in offered:
        alias = canonical.replace(".", "_")
        if alias == canonical:
            continue
        if alias in aliases:
            collisions.add(alias)
        else:
            aliases[alias] = canonical
    for alias in collisions:
        del aliases[alias]

    def _resolve(given: str) -> str:
        """将单个回传工具名解析为规范名称。Args: given。"""
        return given if given in offered else aliases.get(given, given)

    renamed: list[ToolCall] = []
    restored: list[str] = []
    for call in reply.tool_calls:
        given = call["name"]
        canonical = _resolve(given)
        renamed.append(ToolCall({**call, "name": canonical}))
        if canonical != given:
            restored.append(canonical)
    renamed_content = rename_function_call_blocks(reply.content, _resolve)
    if not restored and renamed_content is None:
        return reply
    if restored:
        _logger.warning(
            "tool_call_alias_restored",
            "模型返回了单下划线工具名，已换回规范名",
            tools=",".join(restored),
        )
    updates: dict[str, object] = {"tool_calls": renamed}
    if renamed_content is not None:
        updates["content"] = renamed_content
    return reply.model_copy(update=updates)

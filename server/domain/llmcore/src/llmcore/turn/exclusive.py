"""从同批模型工具调用中隔离需独占执行的调用。"""

from collections.abc import Set

from langchain_core.messages import AIMessage

from llmcore.tools.names import filter_function_call_blocks


def isolate_exclusive_call(
    reply: AIMessage, exclusive_names: Set[str]
) -> AIMessage:
    """当回复包含独占工具时仅保留首个独占调用。

    Args: reply, exclusive_names。
    """
    selected = next(
        (call for call in reply.tool_calls if call["name"] in exclusive_names),
        None,
    )
    if selected is None:
        return reply
    filtered_content = filter_function_call_blocks(
        reply.content, selected.get("id")
    )
    if (
        len(reply.tool_calls) == 1
        and not reply.invalid_tool_calls
        and filtered_content is None
    ):
        return reply
    updates: dict[str, object] = {
        "tool_calls": [selected],
        "invalid_tool_calls": [],
    }
    if filtered_content is not None:
        updates["content"] = filtered_content
    return reply.model_copy(update=updates)

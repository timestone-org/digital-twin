"""提供保留 OpenAI 兼容端点思考内容增量的对话模型子类。"""

from typing import Any, cast

from langchain_core.outputs import ChatGenerationChunk
from langchain_openai import ChatOpenAI

from llmcore.deltas import REASONING_KEY


class ReasoningChatOpenAI(ChatOpenAI):
    """在流式分块转换时保留思考过程增量的对话模型。"""

    def _convert_chunk_to_generation_chunk(
        self,
        chunk: dict[Any, Any],
        default_chunk_class: type[Any],
        base_generation_info: dict[Any, Any] | None,
    ) -> ChatGenerationChunk | None:
        """转换流式分块并保留其中的思考过程增量。

        Args: chunk, default_chunk_class, base_generation_info。
        """
        generated = super()._convert_chunk_to_generation_chunk(  # type: ignore[reportUnknownMemberType]  # 私有方法接缝
            chunk, default_chunk_class, base_generation_info
        )
        if generated is None:
            return None
        thought = _thought_of(chunk)
        if thought:
            generated.message.additional_kwargs[REASONING_KEY] = thought
        return generated


def _thought_of(chunk: dict[Any, Any]) -> str:
    """从原始流式分块中提取思考过程增量；不存在时返回空串。

    Args: chunk。
    """
    choices = chunk.get("choices")
    if not isinstance(choices, list):
        return ""
    first = next(iter(cast("list[dict[str, Any]]", choices)), None)
    if first is None:
        return ""
    delta = cast("dict[str, object]", first.get("delta") or {})
    given = delta.get(REASONING_KEY)
    return given if isinstance(given, str) else ""

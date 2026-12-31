"""验证模型流式增量在正文与推理两路上的解析与分发契约。"""

from typing import Any

from langchain_core.messages import AIMessageChunk

from llmcore.deltas import (
    REASONING_KEY,
    DeltaChannel,
    emit,
    reasoning_of,
    text_of,
)


def _sink() -> tuple[list[tuple[DeltaChannel, str]], Any]:
    """创建记录分发结果的接收回调。"""
    seen: list[tuple[DeltaChannel, str]] = []

    def push(channel: DeltaChannel, text: str) -> None:
        """记录单条增量通道与文本。

        Args: channel, text。
        """
        seen.append((channel, text))

    return seen, push


def test_a_plain_string_chunk_is_read_as_is() -> None:
    """验证纯字符串消息块按原文提取正文。"""
    assert text_of(AIMessageChunk(content="好的")) == "好的"


def test_a_block_list_keeps_only_the_text_blocks() -> None:
    """验证多模态块列表仅拼接文本块内容。"""
    chunk = AIMessageChunk(
        content=[
            {"type": "text", "text": "看图："},
            {"type": "image_url", "image_url": {"url": "data:image/png;,"}},
            {"type": "text", "text": "这里偏高"},
        ]
    )

    assert text_of(chunk) == "看图：这里偏高"


def test_a_bare_string_inside_the_block_list_still_counts() -> None:
    """验证块列表中的裸字符串被计入正文。"""
    assert text_of(AIMessageChunk(content=["半句", "话"])) == "半句话"


def test_thinking_is_empty_when_the_endpoint_does_not_send_it() -> None:
    """验证未提供推理内容时返回空字符串。"""
    assert reasoning_of(AIMessageChunk(content="好的")) == ""


def test_thinking_comes_before_the_answer() -> None:
    """验证同块含推理与正文时先分发推理再分发正文。"""
    seen, push = _sink()
    emit(
        AIMessageChunk(
            content="好的", additional_kwargs={REASONING_KEY: "先查点位"}
        ),
        push,
    )

    assert seen == [("reasoning", "先查点位"), ("text", "好的")]


def test_an_empty_block_hands_nothing_over() -> None:
    """验证空文本块不触发增量分发。"""
    seen, push = _sink()
    emit(AIMessageChunk(content=""), push)

    assert seen == []


def _reasoning_block(text: str) -> dict[str, Any]:
    """构造测试用推理摘要内容块。

    Args: text。
    """
    return {
        "type": "reasoning",
        "index": 0,
        "summary": [{"index": 0, "type": "summary_text", "text": text}],
    }


def test_the_responses_dialect_puts_the_thinking_in_a_content_block() -> None:
    """验证推理摘要内容块仅输出到推理通道而不混入正文。"""
    chunk = AIMessageChunk(content=[_reasoning_block("**在想过河顺序**")])

    assert reasoning_of(chunk) == "**在想过河顺序**"
    assert text_of(chunk) == ""


def test_a_reasoning_block_without_a_summary_hands_nothing_over() -> None:
    """验证不含摘要的推理块不触发增量分发。"""
    seen, push = _sink()
    emit(AIMessageChunk(content=[{"type": "reasoning", "summary": []}]), push)

    assert seen == []

"""验证流式思考内容解析契约及异常分块的安全处理。"""

from typing import Any

from langchain_core.messages import AIMessageChunk

from llmcore.deltas import REASONING_KEY, reasoning_of
from llmcore.reasoning import ReasoningChatOpenAI


def _model() -> ReasoningChatOpenAI:
    """构造测试用推理模型实例。"""
    return ReasoningChatOpenAI(api_key="k", model="m")


def _chunk(delta: dict[str, Any]) -> dict[str, Any]:
    """构造包含单个增量片段的流式响应分块。

    Args: delta。
    """
    return {"choices": [{"index": 0, "delta": delta, "finish_reason": None}]}


def test_the_thinking_survives_the_conversion() -> None:
    """验证流式分块中的思考内容在转换后得以保留。"""
    generated = _model()._convert_chunk_to_generation_chunk(
        _chunk({"role": "assistant", REASONING_KEY: "先查点位"}),
        AIMessageChunk,
        None,
    )

    assert generated is not None
    assert reasoning_of(generated.message) == "先查点位"


def test_a_plain_text_chunk_carries_no_thinking() -> None:
    """验证纯文本流式分块不携带思考内容。"""
    generated = _model()._convert_chunk_to_generation_chunk(
        _chunk({"role": "assistant", "content": "好的"}),
        AIMessageChunk,
        None,
    )

    assert generated is not None
    assert reasoning_of(generated.message) == ""
    assert generated.message.content == "好的"


def test_a_chunk_without_choices_does_not_blow_up_the_stream() -> None:
    """验证缺少候选列表的流式分块可安全转换且思考内容为空。"""
    generated = _model()._convert_chunk_to_generation_chunk(
        {"usage": {"total_tokens": 12}},
        AIMessageChunk,
        None,
    )

    assert generated is not None
    assert reasoning_of(generated.message) == ""


def test_a_chunk_the_library_drops_stays_dropped() -> None:
    """验证无法生成消息块的输入仍返回空结果。"""
    generated = _model()._convert_chunk_to_generation_chunk(
        {"type": "content.delta"},
        AIMessageChunk,
        None,
    )

    assert generated is None


def test_an_empty_choice_list_carries_no_thinking() -> None:
    """验证候选列表为空的流式分块可安全转换且思考内容为空。"""
    generated = _model()._convert_chunk_to_generation_chunk(
        {"choices": [], "usage": {"total_tokens": 12}},
        AIMessageChunk,
        None,
    )

    assert generated is not None
    assert reasoning_of(generated.message) == ""


def test_a_non_string_thinking_field_is_ignored() -> None:
    """验证非字符串类型的思考字段会被忽略。"""
    generated = _model()._convert_chunk_to_generation_chunk(
        _chunk({"role": "assistant", REASONING_KEY: 42}),
        AIMessageChunk,
        None,
    )

    assert generated is not None
    assert reasoning_of(generated.message) == ""

"""验证历史摘要的生成、复用判定、序列化往返与失败兜底契约。"""

import json
from typing import Any

import httpx2
import pytest
from langchain_core.messages import AIMessage, HumanMessage
from openai import AsyncOpenAI
from pydantic import SecretStr
from unit.fakes import ScriptedResponder

from llmcore import ModelChoice, ModelUnavailable
from llmcore.deltas import text_of
from llmcore.endpoints import ChatEndpoint
from llmcore.memory import HistoryRow, Summary
from llmcore.memory import summarize as fold
from llmcore.openai_compat import OpenAiCompatAdapter
from llmcore.reasoning import ReasoningChatOpenAI
from llmcore.testing import NullSummarizer

STAMP = "std:summary"  # 测试用摘要来源标识


def _row(role: str, text: str, seq: int) -> HistoryRow:
    """构造测试用历史消息行。

    Args: role, text, seq。
    """
    return HistoryRow(role=role, seq=seq, content_json={"text": text})


def _summary(through: int = 10, model: str = STAMP) -> Summary:
    """构造测试用摘要对象。

    Args: through, model。
    """
    return Summary(through_seq=through, text="早先聊了锅炉", model=model)


class _Boom:
    """模拟固定抛出模型不可用异常的响应器。"""

    async def respond(self, **kwargs: Any) -> AIMessage:
        """抛出模型不可用异常以模拟调用失败。

        Args: kwargs。
        """
        del kwargs
        raise ModelUnavailable("端点不通")


def test_the_stamp_tells_which_route_and_tier_folded_it() -> None:
    """验证摘要标识由模型档位与类别组合生成。"""
    got = fold.stamp_of(ModelChoice(kind="summary", profile="std"))

    assert got == "std:summary"


def test_the_same_step_reuses_the_stored_text_verbatim() -> None:
    """验证边界与来源标识一致时原样复用已有摘要。"""
    stored = _summary(through=10)

    assert fold.reuse(stored, 10, STAMP) is stored


def test_crossing_a_step_forces_a_refold() -> None:
    """验证边界序号变化时不复用已有摘要。"""
    assert fold.reuse(_summary(through=10), 20, STAMP) is None


def test_switching_models_forces_a_refold() -> None:
    """验证摘要来源标识变化时不复用已有摘要。"""
    assert fold.reuse(_summary(model="std:summary"), 10, "fast:summary") is None


def test_nothing_stored_means_nothing_to_reuse() -> None:
    """验证无历史摘要时复用判定返回空值。"""
    assert fold.reuse(None, 10, STAMP) is None


def test_the_summary_hangs_at_the_very_front_of_the_history() -> None:
    """验证摘要转换为前置历史消息且保留摘要正文。"""
    got = fold.messages_of(_summary())

    assert len(got) == 1
    assert "早先聊了锅炉" in str(got[0].content)


def test_no_summary_hangs_nothing() -> None:
    """验证无摘要时返回空消息列表。"""
    assert fold.messages_of(None) == []


def test_summary_identity_requires_an_internal_human_message_marker() -> None:
    """验证摘要消息识别要求同时满足消息类型与内部标记。"""
    summary = fold.messages_of(_summary())[0]

    assert fold.is_summary_message(summary)
    assert not fold.is_summary_message(HumanMessage(content=summary.content))
    assert not fold.is_summary_message(
        AIMessage(
            content=summary.content, response_metadata=summary.response_metadata
        )
    )


def _response_output() -> list[dict[str, object]]:
    """构造测试用 Responses 接口输出块列表。"""
    return [
        {
            "type": "message",
            "id": "m1",
            "role": "assistant",
            "status": "completed",
            "content": [
                {"type": "output_text", "text": "摘要可见", "annotations": []}
            ],
        }
    ]


def _wire_reply(is_responses: bool) -> dict[str, object]:
    """构造模拟对话接口的最小成功响应体。

    Args: is_responses。
    """
    if is_responses:
        return {
            "id": "r1",
            "created_at": 0,
            "model": "test-model",
            "object": "response",
            "status": "completed",
            "output": _response_output(),
            "usage": {
                "input_tokens": 20,
                "output_tokens": 4,
                "total_tokens": 24,
            },
        }
    return {
        "id": "c1",
        "created": 0,
        "model": "test-model",
        "object": "chat.completion",
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": "摘要可见"},
                "finish_reason": "stop",
            }
        ],
        "usage": {
            "prompt_tokens": 20,
            "completion_tokens": 4,
            "total_tokens": 24,
        },
    }


async def _wire_model() -> ReasoningChatOpenAI:
    """通过适配器构造用于验证请求序列化的模型实例。"""
    endpoint = ChatEndpoint(
        base_url="https://model.invalid",
        api_key=SecretStr("test-key"),
        model="test-model",
        timeout_s=1,
    )
    adapter = OpenAiCompatAdapter(
        resolve=lambda _kind: endpoint, label="test", models=("test-model",)
    )
    model = await adapter.build(ModelChoice())
    assert isinstance(model, ReasoningChatOpenAI)
    return model


@pytest.mark.parametrize(
    "is_responses", [False, True], ids=["chat", "responses"]
)
async def test_internal_summary_marker_does_not_reach_the_model_wire(
    is_responses: bool,
) -> None:
    """验证内部摘要标记不会泄漏到发往模型的请求体中。

    Args: is_responses。
    """
    messages = fold.messages_of(_summary())
    assert fold.is_summary_message(messages[0])
    requests: list[bytes] = []

    def handle(request: httpx2.Request) -> httpx2.Response:
        """校验请求内容并返回模拟成功响应。

        Args: request。
        """
        requests.append(request.content)
        assert request.url.path == (
            "/responses" if is_responses else "/chat/completions"
        )
        assert b"llmcore_summary" not in request.content
        assert b"response_metadata" not in request.content
        body: object = json.loads(request.content)
        assert "早先聊了锅炉" in str(body)
        return httpx2.Response(200, json=_wire_reply(is_responses))

    model = await _wire_model()
    async with (
        httpx2.AsyncClient(
            transport=httpx2.MockTransport(handle), timeout=1
        ) as http,
        AsyncOpenAI(
            api_key="test-key",
            base_url="https://model.invalid",
            http_client=http,
            max_retries=0,
        ) as client,
    ):
        model.root_async_client = client
        model.async_client = client.chat.completions
        model.use_responses_api = is_responses
        reply = await model.ainvoke(messages)

    assert text_of(reply) == "摘要可见"
    assert len(requests) == 1


def test_a_summary_survives_a_round_trip_through_the_column() -> None:
    """验证摘要对象经 JSON 编解码往返后保持一致。"""
    made = _summary()

    assert fold.stored_of(fold.as_json(made)) == made


def test_a_dirty_column_reads_as_no_summary_instead_of_blowing_up() -> None:
    """验证格式非法或字段缺失的存储数据安全解析为空摘要。"""
    assert fold.stored_of(None) is None
    assert fold.stored_of("不是对象") is None
    assert fold.stored_of({"through_seq": "十", "text": "x"}) is None
    assert fold.stored_of({"through_seq": 10, "text": ""}) is None
    assert fold.stored_of({"text": "缺了边界"}) is None


async def test_the_null_summarizer_folds_nothing_and_says_so() -> None:
    """验证空摘要器直接返回空结果。"""
    got = await NullSummarizer().fold([_row("user", "问", 1)], 10, None)

    assert got is None


async def test_a_real_fold_carries_the_boundary_and_the_stamp() -> None:
    """验证模型摘要器生成的摘要包含边界序号与来源标识。"""
    responder = ScriptedResponder([AIMessage(content="聊过锅炉参数")])
    folder = fold.ModelSummarizer(model=responder, profile="std")

    got = await folder.fold(
        [_row("user", "锅炉压力多少", 1), _row("assistant", "9.8 MPa", 2)],
        10,
        None,
    )

    assert got is not None
    assert got.through_seq == 10
    assert got.model == STAMP
    assert "锅炉" in got.text


async def test_structured_summary_keeps_text_and_excludes_reasoning() -> None:
    """验证结构化模型响应仅提取正文文本并排除推理块。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content=[
                    {
                        "type": "reasoning",
                        "summary": [
                            {"type": "summary_text", "text": "内部推理不应存储"}
                        ],
                        "encrypted_content": "private-reasoning",
                    },
                    {"type": "text", "text": "T001 温度26.5，用户要求只读。"},
                ]
            )
        ]
    )
    folder = fold.ModelSummarizer(model=responder, profile="std")

    got = await folder.fold([_row("user", "只读解释T001温度", 1)], 2, None)

    assert got is not None
    assert got.text == "T001 温度26.5，用户要求只读。"
    assert got.through_seq == 2


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        ("T001 温度26.5", "T001 温度26.5"),
        ("   ", None),
        ([], None),
        ([{"type": "text", "text": ""}], None),
        (
            [
                {
                    "type": "reasoning",
                    "summary": [{"type": "summary_text", "text": "内部推理"}],
                    "encrypted_content": "private-reasoning",
                }
            ],
            None,
        ),
        ([{"type": "refusal", "refusal": "不可作为既定事实"}], None),
    ],
)
async def test_summary_text_shapes(
    content: str | list[str | dict[str, Any]], expected: str | None
) -> None:
    """验证各类模型输出形态的摘要文本提取结果。

    Args: content, expected。
    """
    responder = ScriptedResponder([AIMessage(content=content)])
    folder = fold.ModelSummarizer(model=responder, profile="std")

    got = await folder.fold([_row("user", "只读解释T001温度", 1)], 2, None)

    assert (got.text if got is not None else None) == expected


async def test_folding_feeds_the_previous_summary_not_the_whole_past() -> None:
    """验证增量折叠会将上一版摘要纳入模型输入。"""
    responder = ScriptedResponder([AIMessage(content="又聊了给水泵")])
    folder = fold.ModelSummarizer(model=responder, profile="std")

    await folder.fold([_row("user", "给水泵呢", 11)], 20, _summary())

    fed = "".join(str(one.content) for one in responder.asked[0])
    assert "早先聊了锅炉" in fed


async def test_tool_messages_never_reach_the_summary() -> None:
    """验证工具回执消息不会被送入摘要生成输入。"""
    responder = ScriptedResponder([AIMessage(content="折好了")])
    folder = fold.ModelSummarizer(model=responder, profile="std")

    await folder.fold(
        [_row("user", "问一句", 1), _row("tool", '{"hits": 3}', 2)], 10, None
    )

    fed = "".join(str(one.content) for one in responder.asked[0])
    assert "hits" not in fed


async def test_a_failed_fold_gives_none_instead_of_taking_the_turn_down() -> (
    None
):
    """验证摘要生成失败时返回空值而不中断调用流程。"""
    folder = fold.ModelSummarizer(model=_Boom(), profile="std")

    got = await folder.fold([_row("user", "问", 1)], 10, None)

    assert got is None

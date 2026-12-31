"""验证 SSE 事件分帧格式、载荷校验与闭合事件集合契约。"""

import json

import pytest
from pydantic import ValidationError

from llmcore.output import events
from llmcore.output.payloads import ContextPayload
from llmcore.turn.types import (
    ClientToolCall,
    TurnDelta,
    TurnOutcome,
    TurnStep,
)


def _payload(frame: str) -> dict[str, object]:
    """解析 SSE 帧中的 JSON 数据载荷。

    Args: frame。
    """
    line = next(
        part for part in frame.splitlines() if part.startswith("data: ")
    )
    body = json.loads(line.removeprefix("data: "))
    assert isinstance(body, dict)
    return body


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("used_tokens", -1),
        ("used_tokens", 1.5),
        ("max_tokens", 0),
        ("max_tokens", -1),
        ("percent", -0.1),
        ("percent", 100.1),
        ("percent", float("inf")),
        ("percent", float("nan")),
        ("state", "unknown"),
        ("compression_count", -1),
        ("is_estimated", "not-a-bool"),
    ],
)
def test_context_payload_rejects_invalid_wire_values(
    field: str, value: object
) -> None:
    """验证上下文载荷模型拒绝非法字段取值。

    Args: field, value。
    """
    payload: dict[str, object] = {
        "used_tokens": 0,
        "max_tokens": 1,
        "percent": 0,
        "is_estimated": True,
        "state": "ready",
        "compression_count": 0,
    }
    with pytest.raises(ValidationError) as caught:
        ContextPayload.model_validate({**payload, field: value})
    assert caught.value.errors()[0]["loc"] == (field,)


@pytest.mark.parametrize("percent", [0, 100])
def test_context_payload_accepts_percentage_boundaries(percent: int) -> None:
    """验证上下文载荷模型接受百分比边界值。

    Args: percent。
    """
    payload = ContextPayload(
        used_tokens=0,
        max_tokens=1,
        percent=percent,
        is_estimated=False,
        state="ready",
        compression_count=0,
    )
    assert payload.percent == percent


def test_a_frame_ends_with_a_blank_line() -> None:
    """验证每个 SSE 帧以空行结束。"""
    assert events.frame("step", {"a": 1}).endswith("\n\n")


def test_a_multiline_payload_is_flattened_to_one_line() -> None:
    """验证含换行的载荷被编码为单行数据字段。"""
    frame = events.frame("step", {"text": "第一行\n第二行"})
    data_lines = [
        part for part in frame.splitlines() if part.startswith("data: ")
    ]
    assert len(data_lines) == 1


def test_a_payload_that_json_cannot_reach_still_frames() -> None:
    """验证不可直接序列化的对象仍能生成合法帧。"""
    frame = events.frame("step", {"when": object()})
    assert "data: " in frame


def test_a_step_frame_carries_what_the_list_renders() -> None:
    """验证步骤帧包含展示所需的类型与标题字段。"""
    step = TurnStep(
        kind="server_tool",
        name="points.search",
        state="succeeded",
        title="跑完了",
    )
    body = _payload(events.step_frame(step))
    assert body["kind"] == "server_tool"
    assert body["title"] == "跑完了"


def test_a_step_frame_carries_the_input_and_output_it_can_show() -> None:
    """验证步骤帧携带可展示的输入与输出摘要。"""
    step = TurnStep(
        kind="server_tool",
        name="points.search",
        state="succeeded",
        title="跑完了",
        input_json={"q": "温度"},
        output_json={"body": "命中 3 条"},
    )
    body = _payload(events.step_frame(step))
    assert body["input"] == {"q": "温度"}
    assert body["output"] == "命中 3 条"


def test_a_step_without_input_frames_them_as_null() -> None:
    """验证无输入输出的步骤帧将对应字段序列化为空值。"""
    step = TurnStep(
        kind="model", name="model", state="succeeded", title="给出答复"
    )
    body = _payload(events.step_frame(step))
    assert body["input"] is None
    assert body["output"] is None


def test_a_finished_turn_frames_as_done() -> None:
    """验证已完成的轮次输出完成事件帧。"""
    frame = events.outcome_frame(TurnOutcome(reply="好了"))
    assert events.EVENT_DONE in frame
    assert _payload(frame)["reply"] == "好了"


def test_a_waiting_turn_frames_as_a_client_request() -> None:
    """验证待续轮次输出客户端工具请求帧。"""
    outcome = TurnOutcome(
        pending=(
            ClientToolCall(
                call_id="c1",
                name="dashboard.write_binding",
                arguments={"node_id": "n1"},
            ),
        )
    )
    frame = events.outcome_frame(outcome)
    assert events.EVENT_CLIENT_TOOL in frame
    calls = _payload(frame)["calls"]
    assert isinstance(calls, list)
    assert calls[0]["call_id"] == "c1"


def test_an_error_frame_carries_the_trace_id() -> None:
    """验证错误事件帧携带错误码与链路标识。"""
    body = _payload(events.error_frame(52202, "模型暂时不可用", "abc123"))
    assert body["trace_id"] == "abc123"
    assert body["code"] == 52202


def test_the_event_names_are_a_closed_set() -> None:
    """验证事件名称集合与约定常量完全一致。"""
    assert set(events.EVENT_NAMES) == {
        events.EVENT_CONTEXT,
        events.EVENT_DELTA,
        events.EVENT_STEP,
        events.EVENT_CLIENT_TOOL,
        events.EVENT_DONE,
        events.EVENT_ERROR,
        events.EVENT_PLAN,
    }


def test_a_delta_frame_says_which_channel_it_came_from() -> None:
    """验证增量事件帧明确标注输出通道与文本。"""
    body = _payload(
        events.delta_frame(TurnDelta(channel="reasoning", text="先查点位"))
    )

    assert body["channel"] == "reasoning"
    assert body["text"] == "先查点位"

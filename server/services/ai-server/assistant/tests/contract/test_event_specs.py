"""验证 SSE 事件声明、实际输出帧与前端引用契约一致。"""

import json
from pathlib import Path
from typing import Any

import pytest

from ai_assistant.apps.chat.api.advance import _frame_of
from llmcore.output import events
from llmcore.output.events import EVENT_SPECS
from llmcore.output.payloads import ContextPayload
from llmcore.output.ports import EventSpec
from llmcore.turn.types import (
    ClientToolCall,
    TurnDelta,
    TurnOutcome,
    TurnStep,
)

_REPO = Path(__file__).resolve().parents[6]  # 仓库根目录
_DECODERS = (  # 前端事件解帧源码路径
    _REPO / "web/app/src/features/ai/turnLoop.ts",
    _REPO / "web/app/src/features/ai/turnRunner.ts",
)
_CONTRACTS = _REPO / "web/packages/contracts/src/assistant.ts"  # 前端契约路径


def _source_of(path: Path) -> str:
    """读取指定前端源码文件内容。

    Args: path。
    """
    assert path.is_file(), f"找不到 {path}，这条闸没真跑起来"
    return path.read_text(encoding="utf-8")


WIRE_NAMES = (  # 约定的 SSE 事件线名
    "context",
    "message.delta",
    "step",
    "client_tool.request",
    "turn.done",
    "error",
    "plan",
)


def _sample_frames() -> dict[str, str]:
    """为每类 SSE 事件构造一帧示例输出。"""
    step = TurnStep(
        kind="server_tool",
        name="points.search",
        state="succeeded",
        title="找点位",
        input_json={"keyword": "温度"},
        output_json={"body": "找到 3 个"},
        error=None,
    )
    calls = (ClientToolCall(call_id="c1", name="dashboard.save", arguments={}),)
    return {
        events.EVENT_CONTEXT: _frame_of(
            ContextPayload(
                used_tokens=1000,
                max_tokens=32768,
                percent=3.1,
                is_estimated=True,
                state="ready",
                compression_count=0,
            )
        ),
        events.EVENT_DELTA: events.delta_frame(
            TurnDelta(channel="answer", text="好")
        ),
        events.EVENT_STEP: events.step_frame(step),
        events.EVENT_CLIENT_TOOL: events.outcome_frame(
            TurnOutcome(pending=calls)
        ),
        events.EVENT_DONE: events.outcome_frame(TurnOutcome(reply="做完了")),
        events.EVENT_ERROR: events.error_frame(500, "炸了", "t1"),
        events.EVENT_PLAN: events.plan_frame({"title": "计划", "items": []}),
    }


def _body_of(raw: str) -> dict[str, Any]:
    """从单帧 SSE 文本中解析 JSON 载荷对象。

    Args: raw。
    """
    line = next(one for one in raw.splitlines() if one.startswith("data: "))
    parsed: dict[str, Any] = json.loads(line[len("data: ") :])
    return parsed


def test_the_wire_names_are_exactly_the_declared_contract() -> None:
    """验证事件声明的名称顺序与约定线名一致。"""
    assert tuple(spec.name for spec in EVENT_SPECS) == WIRE_NAMES


def test_the_name_tuple_is_derived_from_the_specs() -> None:
    """验证事件名称集合与事件声明保持一致。"""
    derived = tuple(spec.name for spec in EVENT_SPECS)
    assert derived == events.EVENT_NAMES


@pytest.mark.parametrize("spec", EVENT_SPECS, ids=lambda one: one.name)
def test_every_declared_payload_matches_the_real_frame(
    spec: EventSpec,
) -> None:
    """验证每类事件声明的载荷字段与实际帧字段一致。

    Args: spec。
    """
    fields = set(spec.payload.model_fields)
    assert set(_body_of(_sample_frames()[spec.name])) == fields


def test_the_frontend_decoder_handles_every_declared_event() -> None:
    """验证前端解帧逻辑覆盖全部已声明事件。"""
    source = "\n".join(_source_of(path) for path in _DECODERS)
    missing = [one.name for one in EVENT_SPECS if f"'{one.name}'" not in source]
    assert missing == []


def test_the_frontend_name_table_lists_every_declared_event() -> None:
    """验证前端事件名称表包含全部已声明事件。"""
    source = _source_of(_CONTRACTS)
    missing = [one.name for one in EVENT_SPECS if f"'{one.name}'" not in source]
    assert missing == []

"""定义回合 SSE 事件枚举与事件帧构造函数。"""

import json
from typing import Any

from llmcore.output import payloads, step_preview
from llmcore.output.ports import EventSpec
from llmcore.turn.types import (
    TurnDelta,
    TurnOutcome,
    TurnStep,
)

EVENT_DELTA = "message.delta"  # 增量文本事件名
EVENT_STEP = "step"  # 步骤完成事件名
EVENT_CLIENT_TOOL = "client_tool.request"  # 浏览器工具请求事件名
EVENT_DONE = "turn.done"  # 回合结束事件名
EVENT_ERROR = "error"  # 回合内错误事件名
EVENT_PLAN = "plan"  # 计划快照事件名
EVENT_CONTEXT = "context"  # 上下文容量状态事件名

EVENT_SPECS: tuple[EventSpec, ...] = (  # 回合 SSE 事件规格表
    EventSpec(
        name=EVENT_CONTEXT,
        payload=payloads.ContextPayload,
        note="模型调用前后及压缩过程中报告上下文容量",
    ),
    EventSpec(
        name=EVENT_DELTA,
        payload=payloads.DeltaPayload,
        note="模型每吐一小块发一帧，不攒",
    ),
    EventSpec(
        name=EVENT_STEP,
        payload=payloads.StepPayload,
        note="一步跑完，带一份钳过的入参与产出预览",
    ),
    EventSpec(
        name=EVENT_CLIENT_TOOL,
        payload=payloads.ClientToolPayload,
        note="回合停下来等浏览器执行这几件",
    ),
    EventSpec(
        name=EVENT_DONE,
        payload=payloads.DonePayload,
        note="回合结束",
    ),
    EventSpec(
        name=EVENT_ERROR,
        payload=payloads.ErrorPayload,
        note="回合内失败；⚠ 不等于 HTTP 错误",
    ),
    EventSpec(
        name=EVENT_PLAN,
        payload=payloads.PlanPayload,
        note="计划变了，整份快照下发（ADR-0024）",
    ),
)

# 闭合事件名集合
EVENT_NAMES = tuple(spec.name for spec in EVENT_SPECS)


def frame(name: str, body: dict[str, Any]) -> str:
    """将事件名与载荷字典编码为单帧 SSE 文本。

    Args: name, body。
    """
    payload = json.dumps(body, ensure_ascii=False, default=str)
    return f"event: {name}\ndata: {payload}\n\n"


def delta_frame(delta: TurnDelta) -> str:
    """构造增量文本事件的 SSE 帧。

    Args: delta。
    """
    return frame(EVENT_DELTA, {"channel": delta.channel, "text": delta.text})


def step_frame(step: TurnStep) -> str:
    """构造步骤完成事件的 SSE 帧。

    Args: step。
    """
    return frame(
        EVENT_STEP,
        {
            "kind": step.kind,
            "name": step.name,
            "state": step.state,
            "title": step.title,
            "error": step.error,
            "input": step_preview.input_preview(step.input_json),
            "output": step_preview.output_preview(step.output_json),
        },
    )


def outcome_frame(outcome: TurnOutcome) -> str:
    """根据回合结果构造结束或待客户端执行事件的 SSE 帧。

    Args: outcome。
    """
    if outcome.is_waiting:
        return frame(
            EVENT_CLIENT_TOOL,
            {
                "calls": [
                    {
                        "call_id": call.call_id,
                        "name": call.name,
                        "arguments": call.arguments,
                    }
                    for call in outcome.pending
                ]
            },
        )
    return frame(EVENT_DONE, {"reply": outcome.reply})


def plan_frame(plan: dict[str, Any]) -> str:
    """构造计划快照事件的 SSE 帧。

    Args: plan。
    """
    return frame(EVENT_PLAN, {"plan": plan})


def error_frame(code: int, message: str, trace_id: str) -> str:
    """构造回合内错误事件的 SSE 帧。

    Args: code, message, trace_id。
    """
    return frame(
        EVENT_ERROR,
        {"code": code, "message": message, "trace_id": trace_id},
    )

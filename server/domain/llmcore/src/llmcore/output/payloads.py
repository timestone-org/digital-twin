"""定义回合 SSE 各类事件的载荷模型声明。"""

from typing import Any, Literal

from pydantic import BaseModel, Field


class ContextPayload(BaseModel):
    """描述当前模型输入的上下文容量与压缩状态。"""

    used_tokens: int = Field(ge=0)
    max_tokens: int = Field(gt=0)
    percent: float = Field(ge=0, le=100)
    is_estimated: bool
    state: Literal["ready", "compressing", "compressed"]
    compression_count: int = Field(ge=0)


class DeltaPayload(BaseModel):
    """描述模型增量输出的频道与文本片段。"""

    channel: str
    text: str


class StepPayload(BaseModel):
    """描述单个执行步骤的状态及入参、产出预览。"""

    kind: str
    name: str
    state: str
    title: str
    error: str | None
    input: dict[str, str] | None
    output: str | None


class ClientToolCallPayload(BaseModel):
    """描述需交由浏览器执行的单次工具调用。"""

    call_id: str
    name: str
    arguments: dict[str, Any]


class ClientToolPayload(BaseModel):
    """描述回合暂停等待浏览器执行的工具调用列表。"""

    calls: list[ClientToolCallPayload]


class DonePayload(BaseModel):
    """描述回合结束时的最终回复内容。"""

    reply: str


class PlanPayload(BaseModel):
    """描述计划变更后的完整快照载荷。"""

    plan: dict[str, Any]


class ErrorPayload(BaseModel):
    """描述回合内失败的错误码、消息与追踪标识。"""

    code: int
    message: str
    trace_id: str

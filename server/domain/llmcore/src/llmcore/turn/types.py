"""定义回合流转中的步骤、客户端待办、增量与结果模型。"""

from dataclasses import dataclass, field
from typing import Any, Literal

from llmcore import DeltaChannel

StepKind = Literal["model", "server_tool", "client_tool"]
StepState = Literal["succeeded", "failed", "awaiting_client"]


@dataclass(frozen=True)
class ClientToolCall:
    """表示需交由浏览器执行的工具调用。"""

    # 模型分配的调用标识
    call_id: str
    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True)
class TurnDelta:
    """表示模型流式输出的单个增量片段。"""

    channel: DeltaChannel
    text: str


@dataclass(frozen=True)
class TurnStep:
    """表示回合执行中的单个步骤记录。"""

    kind: StepKind
    name: str
    state: StepState
    # 面向用户的步骤摘要
    title: str
    input_json: dict[str, Any] | None = None
    output_json: dict[str, Any] | None = None
    error: str | None = None


@dataclass(frozen=True)
class TurnOutcome:
    """表示回合结束或等待客户端时的全部产出。"""

    # 本回合新增的消息列表
    messages: list[Any] = field(default_factory=list[Any])
    steps: list[TurnStep] = field(default_factory=list[TurnStep])
    # 待浏览器执行的客户端工具调用
    pending: tuple[ClientToolCall, ...] = ()
    # 助手本轮生成的回复文本
    reply: str = ""

    @property
    def is_waiting(self) -> bool:
        """判断回合是否处于等待客户端执行状态。"""
        return bool(self.pending)

"""提供测试用的对话假模型、空摘要器、回合消费辅助与工具调用构造器。"""

from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass
from typing import Any, cast

from langchain_core.callbacks import (
    AsyncCallbackManagerForLLMRun,
    CallbackManagerForLLMRun,
)
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, AIMessageChunk, BaseMessage
from langchain_core.messages.tool import ToolCallChunk
from langchain_core.outputs import (
    ChatGeneration,
    ChatGenerationChunk,
    ChatResult,
)
from langchain_core.runnables import Runnable
from langchain_core.tools import BaseTool
from pydantic import ConfigDict, Field

from llmcore.deltas import REASONING_KEY
from llmcore.memory.ports import HistoryRow, Summary
from llmcore.turn.loop import TurnDeps, stream_turn
from llmcore.turn.types import TurnOutcome


@dataclass(frozen=True)
class NullSummarizer:
    """表示不执行摘要折叠的测试空实现。"""

    async def fold(
        self,
        dropped: Sequence[HistoryRow],  # noqa: ARG002  # 协议要求保留签名
        through_seq: int,  # noqa: ARG002  # 协议要求保留签名
        previous: Summary | None,  # noqa: ARG002  # 协议要求保留签名
    ) -> Summary | None:
        """始终返回 None 表示未生成摘要。

        Args: dropped, through_seq, previous。
        """
        return None


async def run_turn(deps: TurnDeps, messages: list[BaseMessage]) -> TurnOutcome:
    """消费回合事件流并返回最终结果。

    Args: deps, messages。
    """
    async for event in stream_turn(deps, messages):
        if isinstance(event, TurnOutcome):
            return event
    raise RuntimeError("回合流未产出最终结果")


class ScriptedChat(BaseChatModel):
    """按预设脚本或固定回复返回响应的测试用对话模型。"""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    reply: BaseMessage = AIMessage(content="好的")
    script: list[BaseMessage] = Field(default_factory=list[BaseMessage])
    error: Exception | None = None
    calls: int = 0
    seen: list[list[BaseMessage]] = Field(
        default_factory=list[list[BaseMessage]]
    )
    # 已绑定的工具声明
    bound: list[dict[str, Any] | type | Callable[..., Any] | BaseTool] = Field(
        default_factory=list[
            dict[str, Any] | type | Callable[..., Any] | BaseTool
        ]
    )

    @property
    def _llm_type(self) -> str:
        """返回假模型标识名称。"""
        return "scripted"

    def bind_tools(
        self,
        tools: Sequence[dict[str, Any] | type | Callable[..., Any] | BaseTool],
        **kwargs: Any,
    ) -> Runnable[Any, AIMessage]:
        """记录工具声明并返回当前假模型实例。Args: tools, kwargs。"""
        del kwargs
        self.bound = list(tools)
        return cast("Runnable[Any, AIMessage]", self)

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        """记录输入消息并按脚本或异常生成回复。

        Args: messages, stop, run_manager, kwargs。
        """
        del stop, run_manager, kwargs
        self.calls += 1
        self.seen.append(list(messages))
        if self.error is not None:
            raise self.error
        message = self.script.pop(0) if self.script else self.reply
        return ChatResult(generations=[ChatGeneration(message=message)])


def tool_call(tool: str, call_id: str, /, **arguments: Any) -> dict[str, Any]:
    """构造单条工具调用结构。Args: tool, call_id, arguments。"""
    return {"name": tool, "args": dict(arguments), "id": call_id}


def asks(tool: str, call_id: str, /, **arguments: Any) -> AIMessage:
    """构造包含单条工具调用的助手消息。Args: tool, call_id, arguments。"""
    return AIMessage(
        content="", tool_calls=[tool_call(tool, call_id, **arguments)]
    )


class StreamingChat(BaseChatModel):
    """按分块流式输出内容与工具调用的测试用对话模型。"""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    # 分块正文与思考文本
    parts: list[tuple[str, str]] = Field(default_factory=list[tuple[str, str]])
    tool_chunks: list[ToolCallChunk] = Field(
        default_factory=list[ToolCallChunk]
    )
    error: Exception | None = None

    @property
    def _llm_type(self) -> str:
        """返回流式假模型标识名称。"""
        return "streaming"

    def bind_tools(
        self,
        tools: Sequence[dict[str, Any] | type | Callable[..., Any] | BaseTool],
        **kwargs: Any,
    ) -> Runnable[Any, AIMessage]:
        """忽略绑定参数并返回当前假模型实例。Args: tools, kwargs。"""
        del tools, kwargs
        return cast("Runnable[Any, AIMessage]", self)

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        """将全部分块正文拼接为单次非流式回复。

        Args: messages, stop, run_manager, kwargs。
        """
        del messages, stop, run_manager, kwargs
        said = "".join(text for text, _ in self.parts)
        return ChatResult(
            generations=[ChatGeneration(message=AIMessage(content=said))]
        )

    async def _astream(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: AsyncCallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> AsyncIterator[ChatGenerationChunk]:
        """按配置异步逐块输出内容与工具调用分块。

        Args: messages, stop, run_manager, kwargs。
        """
        del messages, stop, run_manager, kwargs
        if self.error is not None:
            raise self.error
        for text, thought in self.parts:
            extra = {REASONING_KEY: thought} if thought else {}
            yield ChatGenerationChunk(
                message=AIMessageChunk(content=text, additional_kwargs=extra)
            )
        for call in self.tool_chunks:
            yield ChatGenerationChunk(
                message=AIMessageChunk(content="", tool_call_chunks=[call])
            )

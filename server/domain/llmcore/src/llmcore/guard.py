"""提供带断路保护、流式分发与用量统计的模型调用封装。"""

from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable

import httpx
import httpx2
from langchain_core.messages import AIMessage, BaseMessage, BaseMessageChunk
from langchain_core.tools import BaseTool
from openai import OpenAIError

from lib.logging import get_logger
from lib.resilience import BreakerOpen, CircuitBreaker
from llmcore import deltas
from llmcore.deltas import DeltaSink
from llmcore.errors import (
    OUR_FAULT,
    ModelRejected,
    ModelUnavailable,
    detail_of,
    reason_of,
)
from llmcore.ports import ModelChoice, ModelSource

_logger = get_logger("chat.llm")

ToolDecl = dict[str, Any] | BaseTool


@runtime_checkable
class Rewire(Protocol):
    """定义模型请求与响应的线形改写协议。"""

    def applies(self, choice: ModelChoice) -> bool:
        """判断是否需要对当前模型选择执行改写。

        Args: choice。
        """
        ...

    def outbound(
        self, tools: Sequence[ToolDecl], messages: list[BaseMessage]
    ) -> tuple[list[ToolDecl], list[BaseMessage]]:
        """在请求发送前改写工具声明与消息列表。

        Args: tools, messages。
        """
        ...

    def inbound(self, reply: AIMessage) -> AIMessage:
        """在收到响应后还原助手消息。

        Args: reply。
        """
        ...


@dataclass(frozen=True)
class GuardedModel:
    """带断路器保护与流式输出能力的模型调用器。"""

    source: ModelSource
    breaker: CircuitBreaker
    # 是否启用流式输出
    is_streaming: bool = True
    # 按 (档位, 用途) 隔离的断路器映射
    breakers: Mapping[tuple[str, str], CircuitBreaker] = field(
        default_factory=dict[tuple[str, str], CircuitBreaker]
    )
    # 可选的请求与响应线形改写钩子
    rewire: Rewire | None = None

    async def respond(
        self,
        *,
        choice: ModelChoice,
        messages: list[BaseMessage],
        tools: Sequence[dict[str, Any] | BaseTool],
        on_delta: DeltaSink | None = None,
    ) -> AIMessage:
        """发起一次模型补全请求并返回汇总后的助手消息。

        Args: choice, messages, tools, on_delta。
        """
        breaker = self._breaker_of(choice)
        probe_token = self._guard(breaker)
        try:
            return await self._call(breaker, choice, messages, tools, on_delta)
        except BaseException:
            if probe_token is not None:
                breaker.release_probe(probe_token)
            raise

    async def _call(
        self,
        breaker: CircuitBreaker,
        choice: ModelChoice,
        messages: list[BaseMessage],
        tools: Sequence[ToolDecl],
        on_delta: DeltaSink | None,
    ) -> AIMessage:
        """执行模型调用并按错误类别更新断路状态。

        Args: breaker, choice, messages, tools, on_delta。
        """
        model = await self.source(choice)
        rewire = self.rewire if self._rewires(choice) else None
        if rewire is not None:
            tools, messages = rewire.outbound(tools, messages)
        bound = model.bind_tools(list(tools)) if tools else model
        sink = on_delta if self.is_streaming else None
        try:
            reply = (
                await bound.ainvoke(messages)
                if sink is None
                else await _drain(bound.astream(messages), sink)
            )
            answer = _as_ai_message(reply)
        except OUR_FAULT as error:
            _log_rejection(choice, error)
            raise ModelRejected(reason_of(error)) from error
        except (
            TimeoutError,
            httpx.TimeoutException,
            httpx2.TimeoutException,
        ) as error:
            breaker.record_failure("timeout")
            raise ModelUnavailable("模型响应超时，请稍后重试") from error
        except (httpx.TransportError, httpx2.TransportError) as error:
            breaker.record_failure(type(error).__name__)
            raise ModelUnavailable("模型连接中断，请稍后重试") from error
        except OpenAIError as error:
            breaker.record_failure(type(error).__name__)
            raise ModelUnavailable(reason_of(error)) from error
        except ModelUnavailable:
            breaker.record_failure("stream_unavailable")
            raise
        breaker.record_success()
        if rewire is not None:
            answer = rewire.inbound(answer)
        _log_usage(choice, answer)
        return answer

    def _rewires(self, choice: ModelChoice) -> bool:
        """判断当前模型选择是否需要执行线形改写。

        Args: choice。
        """
        return self.rewire is not None and self.rewire.applies(choice)

    def _breaker_of(self, choice: ModelChoice) -> CircuitBreaker:
        """获取当前模型选择对应的断路器实例。

        Args: choice。
        """
        return self.breakers.get(
            (choice.profile, choice.kind),
            self.breaker,
        )

    def _guard(self, breaker: CircuitBreaker) -> int | None:
        """申请断路器放行或探测许可。

        Args: breaker。
        """
        try:
            return breaker.guard()
        except BreakerOpen as error:
            _logger.warning(
                "model_short_circuited", "断路器打开着，本次没有发出去"
            )
            raise ModelUnavailable("模型暂时不可用") from error


def _log_rejection(choice: ModelChoice, error: OpenAIError) -> None:
    """记录模型端点拒绝请求的机器可读详情。

    Args: choice, error。
    """
    _logger.warning(
        "model_call_rejected",
        "模型端点拒绝了这次请求",
        kind=choice.kind,
        profile=choice.profile,
        error=type(error).__name__,
        **detail_of(error),
    )


def usage_of(reply: AIMessage) -> dict[str, int] | None:
    """提取助手消息中的 token 用量统计。

    Args: reply。
    """
    usage = reply.usage_metadata
    if usage is None:
        return None
    details = usage.get("input_token_details") or {}
    return {
        "prompt": usage.get("input_tokens", 0),
        "cached": details.get("cache_read", 0),
        "output": usage.get("output_tokens", 0),
    }


def _log_usage(choice: ModelChoice, reply: AIMessage) -> None:
    """记录一次模型调用的 token 用量日志。

    Args: choice, reply。
    """
    fields = usage_of(reply)
    tags = {"kind": choice.kind, "profile": choice.profile}
    if fields is None:
        _logger.debug("model_usage_absent", "端点没回用量", **tags)
        return
    _logger.info("model_call_usage", "一次模型调用的用量", **tags, **fields)


async def _drain(
    stream: AsyncIterator[BaseMessage], sink: DeltaSink
) -> BaseMessage:
    """消费流式消息并分发增量，合并返回完整消息。

    Args: stream, sink。
    """
    merged: BaseMessage | None = None
    try:
        async for part in stream:
            deltas.emit(part, sink)
            merged = _join(merged, part)
    except ValueError as error:
        raise ModelUnavailable("模型没有回任何内容") from error
    if merged is None:
        raise ModelUnavailable("模型没有回任何内容")
    return merged


def _join(merged: BaseMessage | None, part: BaseMessage) -> BaseMessage:
    """将新接收的消息块合并到已有消息中。

    Args: merged, part。
    """
    if merged is None:
        return part
    if isinstance(merged, BaseMessageChunk) and isinstance(
        part, BaseMessageChunk
    ):
        return merged + part
    return part


def _as_ai_message(reply: BaseMessage) -> AIMessage:
    """校验并收敛模型返回消息为助手消息。

    Args: reply。
    """
    if isinstance(reply, AIMessage):
        return reply
    raise ModelUnavailable("模型回包不是一条助手消息")

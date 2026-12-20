"""提供知识库问答所需的轻量对话模型调用协议与适配实现。"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol, cast, runtime_checkable

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import HumanMessage, SystemMessage
from openai import OpenAIError

from lib.logging import get_logger
from lib.resilience import BreakerOpen, CircuitBreaker
from llmcore import ChatEndpoint, ModelChoice, OpenAiCompatAdapter
from llmcore.errors import ModelUnavailable, classified, is_our_fault
from llmcore.ports import ModelKind

_logger = get_logger("knowledge.llm")

# 模型目录刷新回调类型
Refresh = Callable[[], Awaitable[object]]


class AnswerUnavailable(RuntimeError):
    """未配置可用对话模型时抛出的异常。"""


@runtime_checkable
class ChatAdapter(Protocol):
    """对话模型适配器协议。"""

    def supports(self, kind: ModelKind) -> bool:
        """判断适配器是否支持指定模型类型。Args: kind。"""
        ...

    async def build(self, choice: ModelChoice) -> BaseChatModel:
        """根据模型选择构造可调用对话模型。Args: choice。"""
        ...


@runtime_checkable
class Answerer(Protocol):
    """知识库单次问答调用协议。"""

    @property
    def can_answer(self) -> bool:
        """返回当前是否具备可用对话能力。"""
        ...

    async def complete(self, system: str, user: str) -> str:
        """执行单次对话调用并返回文本答复。Args: system, user。"""
        ...


@dataclass(frozen=True)
class NullAnswerer:
    """未配置对话模型时的空实现。"""

    can_answer: bool = False

    async def complete(self, system: str, user: str) -> str:
        """恒抛出对话不可用异常。Args: system, user。"""
        del system, user
        raise AnswerUnavailable("这套部署没有接对话档")


@dataclass(frozen=True)
class ChatAnswerer:
    """带断路器保护与目录刷新的对话调用实现。"""

    adapter: ChatAdapter
    breaker: CircuitBreaker
    refresh: Refresh | None = None

    @property
    def can_answer(self) -> bool:
        """返回当前是否具备可用对话模型。"""
        return self.adapter.supports("chat")

    async def complete(self, system: str, user: str) -> str:
        """刷新目录并执行受保护的单次对话调用。Args: system, user。"""
        if self.refresh is not None:
            await self.refresh()
        if not self.can_answer:
            raise AnswerUnavailable("这套部署没有接对话档")
        try:
            probe_token = self.breaker.guard()
        except BreakerOpen as error:
            raise ModelUnavailable("模型暂时不可用") from error
        try:
            return await self._ask(system, user)
        except BaseException:
            if probe_token is not None:
                self.breaker.release_probe(probe_token)
            raise

    async def _ask(self, system: str, user: str) -> str:
        """发起模型调用并向断路器记录成败结果。Args: system, user。"""
        model = await self.adapter.build(ModelChoice())
        try:
            reply = await model.ainvoke(
                [SystemMessage(content=system), HumanMessage(content=user)]
            )
        except OpenAIError as error:
            if not is_our_fault(error):
                self.breaker.record_failure(type(error).__name__)
            raise classified(error) from error
        self.breaker.record_success()
        return _text_of(reply.content)


def _text_of(content: object) -> str:
    """将模型返回内容提取为纯文本。Args: content。"""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        rows = cast("list[object]", content)
        return "".join(
            str(cast("dict[str, object]", one).get("text", ""))
            for one in rows
            if isinstance(one, dict)
        )
    return ""


def build_answerer(
    endpoint: ChatEndpoint | ChatAdapter | None,
    breaker: CircuitBreaker,
    *,
    refresh: Refresh | None = None,
) -> Answerer:
    """根据端点或适配器构造问答调用对象。Args: endpoint, breaker, refresh。"""
    if endpoint is None:
        return NullAnswerer()
    if not isinstance(endpoint, ChatEndpoint):
        return ChatAnswerer(adapter=endpoint, breaker=breaker, refresh=refresh)
    fixed = endpoint
    return ChatAnswerer(
        adapter=OpenAiCompatAdapter(
            resolve=lambda _kind: fixed,
            label="知识库对话档",
            models=(fixed.model,),
        ),
        breaker=breaker,
        refresh=refresh,
    )

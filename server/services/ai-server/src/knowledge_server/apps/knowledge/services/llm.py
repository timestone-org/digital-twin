"""提供知识库问答所需的轻量对话模型调用协议与适配实现。"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from langchain_core.messages import HumanMessage, SystemMessage

from llmcore import ModelChoice, ModelDisabled
from llmcore.deltas import text_of
from llmcore.guard import GuardedModel

# 模型目录刷新回调类型
Refresh = Callable[[], Awaitable[object]]


class AnswerUnavailable(RuntimeError):
    """未配置可用对话模型时抛出的异常。"""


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
class ResponderAnswerer:
    """复用受保护对话模型调用器执行单次问答的实现。"""

    responder: GuardedModel
    is_ready: Callable[[], bool]
    refresh: Refresh | None = None

    @property
    def can_answer(self) -> bool:
        """返回当前是否具备可用对话模型。"""
        return self.is_ready()

    async def complete(self, system: str, user: str) -> str:
        """发起单次对话调用并返回纯文本答复。Args: system, user。"""
        try:
            reply = await self.responder.respond(
                choice=ModelChoice(),
                messages=[
                    SystemMessage(content=system),
                    HumanMessage(content=user),
                ],
                tools=(),
                on_delta=None,
            )
        except ModelDisabled as error:
            raise AnswerUnavailable(str(error)) from error
        return text_of(reply)

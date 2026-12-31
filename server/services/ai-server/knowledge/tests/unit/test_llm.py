"""验证知识库问答器经由 GuardedModel 的断路保护、异常转换与正文抽取契约。"""

import httpx
import pytest
from langchain_core.messages import AIMessage
from openai import APIConnectionError, AuthenticationError, OpenAIError

from knowledge_server.apps.knowledge.services.llm import (
    Answerer,
    AnswerUnavailable,
    NullAnswerer,
    ResponderAnswerer,
)
from lib.resilience import CircuitBreaker
from lib.testing.clock import FrozenClock
from llmcore import ModelDisabled
from llmcore.errors import ModelRejected, ModelUnavailable
from llmcore.guard import GuardedModel

# 测试用对话请求
_REQUEST = httpx.Request("POST", "http://endpoint/v1/chat/completions")


class _Model:
    """返回预设助手消息或抛出预设异常的模型替身。"""

    def __init__(
        self,
        *,
        reply: str | list[str | dict[object, object]] = "答案",
        error: Exception | None = None,
    ) -> None:
        """配置模型回复内容与异常。

        Args: reply, error。
        """
        self._reply = reply
        self._error = error

    async def ainvoke(self, messages: object) -> AIMessage:
        """返回预设助手消息或抛出预设异常。

        Args: messages。
        """
        del messages
        if self._error is not None:
            raise self._error
        return AIMessage(content=self._reply)


def _answerer(
    model: _Model | None = None,
    *,
    is_ready: bool = True,
    source_error: Exception | None = None,
    clock: FrozenClock | None = None,
) -> tuple[ResponderAnswerer, CircuitBreaker]:
    """构造接入测试模型与断路器的问答器。

    Args: model, is_ready, source_error, clock。
    """
    breaker = CircuitBreaker(
        name="t",
        failure_threshold=2,
        reset_after_s=30,
        clock=clock or FrozenClock(),
    )

    async def _source(choice: object) -> object:
        """返回预设模型或在禁用及故障场景下抛出异常。Args: choice。"""
        del choice
        if source_error is not None:
            raise source_error
        if not is_ready or model is None:
            raise ModelDisabled("这套部署没有接对话档")
        return model

    responder = GuardedModel(
        source=_source,  # pyright: ignore[reportArgumentType]
        breaker=breaker,
    )
    made = ResponderAnswerer(
        responder=responder,
        is_ready=lambda: is_ready,
    )
    return (made, breaker)


async def test_a_plain_string_reply_comes_back_as_is() -> None:
    """验证纯文本模型响应按原文返回。"""
    made, _ = _answerer(_Model(reply="出口温度 65 ℃"))
    assert isinstance(made, Answerer)
    assert made.can_answer is True
    assert await made.complete("s", "u") == "出口温度 65 ℃"


async def test_a_block_reply_is_flattened() -> None:
    """验证分块结构模型响应仅拼接文本块为纯文本。"""
    made, _ = _answerer(
        _Model(
            reply=[
                {"type": "text", "text": "甲"},
                {"type": "reasoning", "summary": []},
                {"type": "text", "text": "乙"},
            ]
        )
    )
    assert await made.complete("s", "u") == "甲乙"


async def test_model_disabled_translates_to_answer_unavailable() -> None:
    """验证底层模型禁用异常会被转换为知识库问答不可用异常。"""
    made, _ = _answerer(is_ready=False)
    assert made.can_answer is False
    with pytest.raises(AnswerUnavailable, match="对话档"):
        await made.complete("s", "u")


async def test_bad_credentials_never_open_the_breaker() -> None:
    """验证凭证错误归类为请求被拒且不触发断路器打开。"""
    error = AuthenticationError(
        "", response=httpx.Response(401, request=_REQUEST), body=None
    )
    made, _breaker = _answerer(_Model(error=error))
    for _ in range(4):
        with pytest.raises(ModelRejected):
            await made.complete("s", "u")


async def test_a_downstream_failure_opens_the_breaker() -> None:
    """验证下游连接故障归类为不可用并触发断路器保护。"""
    made, breaker = _answerer(
        _Model(error=APIConnectionError(request=_REQUEST))
    )
    with pytest.raises(ModelUnavailable):
        await made.complete("s", "u")
    with pytest.raises(ModelUnavailable):
        await made.complete("s", "u")
    assert breaker.state == "open"
    with pytest.raises(ModelUnavailable, match="暂时不可用"):
        await made.complete("s", "u")


async def test_an_unclassified_error_still_reads_as_unavailable() -> None:
    """验证未分类模型异常仍归类为服务不可用。"""
    made, _ = _answerer(_Model(error=OpenAIError("说不清")))
    with pytest.raises(ModelUnavailable):
        await made.complete("s", "u")


async def test_the_null_answerer_raises_instead_of_answering_empty() -> None:
    """验证空问答器抛出不可用异常而非返回空文本。"""
    made = NullAnswerer()
    assert made.can_answer is False
    assert isinstance(made, Answerer)
    with pytest.raises(AnswerUnavailable):
        await made.complete("s", "u")


def _half_open(breaker: CircuitBreaker, clock: FrozenClock) -> None:
    """将断路器推进至半开状态。

    Args: breaker, clock。
    """
    breaker.record_failure("t")
    breaker.record_failure("t")
    clock.advance(31)
    assert breaker.state == "half_open"


async def test_a_probe_answered_with_our_fault_is_handed_back() -> None:
    """验证半开探测遇到请求被拒时不消耗故障计数或锁定冷却期。"""
    clock = FrozenClock()
    error = AuthenticationError(
        "", response=httpx.Response(401, request=_REQUEST), body=None
    )
    made, breaker = _answerer(_Model(error=error), clock=clock)
    _half_open(breaker, clock)
    with pytest.raises(ModelRejected):
        await made.complete("s", "u")
    with pytest.raises(ModelRejected):
        await made.complete("s", "u")


async def test_a_probe_that_fails_to_build_is_handed_back() -> None:
    """验证半开探测时模型构造失败会归还探测许可。"""
    clock = FrozenClock()
    made, breaker = _answerer(
        source_error=RuntimeError("装不出来"), clock=clock
    )
    _half_open(breaker, clock)
    with pytest.raises(RuntimeError):
        await made.complete("s", "u")
    assert breaker.acquire()[0] is True

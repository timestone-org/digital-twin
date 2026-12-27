"""验证知识库模型调用分档、断路器行为与响应正文抽取契约。"""

import httpx
import pytest
from openai import APIConnectionError, AuthenticationError, OpenAIError

from knowledge_server.apps.knowledge.services.llm import (
    Answerer,
    AnswerUnavailable,
    ChatAnswerer,
    NullAnswerer,
    _text_of,
    build_answerer,
)
from lib.resilience import CircuitBreaker
from lib.testing.clock import FrozenClock
from llmcore.errors import ModelRejected, ModelUnavailable

# 测试用对话请求
_REQUEST = httpx.Request("POST", "http://endpoint/v1/chat/completions")


class _Reply:
    """承载模型响应正文的替身。"""

    def __init__(self, content: object) -> None:
        """保存响应正文内容。

        Args: content。
        """
        self.content = content


class _Model:
    """返回预设正文或异常的模型替身。"""

    def __init__(
        self, *, reply: object = "答案", error: Exception | None = None
    ) -> None:
        """配置模型回复与异常。

        Args: reply, error。
        """
        self._reply = reply
        self._error = error

    async def ainvoke(self, messages: object) -> _Reply:
        """返回预设回复或抛出预设异常。

        Args: messages。
        """
        del messages
        if self._error is not None:
            raise self._error
        return _Reply(self._reply)


class _Adapter:
    """返回测试模型的适配器替身。"""

    def __init__(self, model: _Model) -> None:
        """绑定待返回模型实例。

        Args: model。
        """
        self._model = model

    def supports(self, kind: str) -> bool:
        """声明支持任意模型类型。

        Args: kind。
        """
        del kind
        return True

    async def build(self, choice: object) -> _Model:
        """返回绑定的模型实例。

        Args: choice。
        """
        del choice
        return self._model


def _answerer(model: _Model) -> tuple[ChatAnswerer, CircuitBreaker]:
    """构造接入测试模型与断路器的问答器。

    Args: model。
    """
    breaker = CircuitBreaker(
        name="t", failure_threshold=2, reset_after_s=30, clock=FrozenClock()
    )
    made = ChatAnswerer(
        adapter=_Adapter(model),  # pyright: ignore[reportArgumentType]
        breaker=breaker,
    )
    return (made, breaker)


async def test_a_plain_string_reply_comes_back_as_is() -> None:
    """验证纯文本模型响应按原文返回。"""
    made, _ = _answerer(_Model(reply="出口温度 65 ℃"))
    assert await made.complete("s", "u") == "出口温度 65 ℃"


async def test_a_block_reply_is_flattened() -> None:
    """验证分块结构模型响应会被拼接为纯文本。"""
    made, _ = _answerer(
        _Model(reply=[{"type": "text", "text": "甲"}, {"text": "乙"}])
    )
    assert await made.complete("s", "u") == "甲乙"


def test_an_unknown_content_shape_reads_as_empty() -> None:
    """验证未知响应正文格式被抽取为空字符串。"""
    assert _text_of(None) == ""
    assert _text_of(42) == ""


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
    made, _ = _answerer(_Model(error=APIConnectionError(request=_REQUEST)))
    with pytest.raises(ModelUnavailable):
        await made.complete("s", "u")
    with pytest.raises(ModelUnavailable):
        await made.complete("s", "u")
    with pytest.raises(ModelUnavailable):
        await made.complete("s", "u")


async def test_an_unclassified_error_still_reads_as_unavailable() -> None:
    """验证未分类模型异常仍归类为服务不可用。"""
    made, _ = _answerer(_Model(error=OpenAIError("说不清")))
    with pytest.raises(ModelUnavailable):
        await made.complete("s", "u")


def test_nothing_wired_gives_a_null_answerer() -> None:
    """验证未接入适配器时构造空问答器实例。"""
    breaker = CircuitBreaker(name="t", failure_threshold=1, reset_after_s=1)
    made = build_answerer(None, breaker)
    assert isinstance(made, NullAnswerer)
    assert made.can_answer is False
    assert isinstance(made, Answerer)


async def test_the_null_answerer_raises_instead_of_answering_empty() -> None:
    """验证空问答器抛出不可用异常而非返回空文本。"""
    with pytest.raises(AnswerUnavailable):
        await NullAnswerer().complete("s", "u")


async def test_any_chat_adapter_answers_not_just_the_endpoint_one() -> None:
    """验证任意满足对话适配器协议的实现均可用于问答。"""
    breaker = CircuitBreaker(name="t", failure_threshold=1, reset_after_s=1)
    made = build_answerer(
        _Adapter(
            _Model(reply="经订阅账号答的")
        ),  # pyright: ignore[reportArgumentType]
        breaker,
    )
    assert made.can_answer is True
    assert await made.complete("s", "u") == "经订阅账号答的"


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
    breaker = CircuitBreaker(
        name="t", failure_threshold=2, reset_after_s=30, clock=clock
    )
    error = AuthenticationError(
        "", response=httpx.Response(401, request=_REQUEST), body=None
    )
    made = ChatAnswerer(
        adapter=_Adapter(
            _Model(error=error)
        ),  # pyright: ignore[reportArgumentType]
        breaker=breaker,
    )
    _half_open(breaker, clock)
    with pytest.raises(ModelRejected):
        await made.complete("s", "u")
    with pytest.raises(ModelRejected):
        await made.complete("s", "u")


class _BrokenAdapter(_Adapter):
    """模拟构造失败的模型适配器替身。"""

    async def build(self, choice: object) -> _Model:
        """抛出模型构造异常。

        Args: choice。
        """
        del choice
        raise RuntimeError("装不出来")


async def test_a_probe_that_fails_to_build_is_handed_back() -> None:
    """验证半开探测时模型构造失败会归还探测许可。"""
    clock = FrozenClock()
    breaker = CircuitBreaker(
        name="t", failure_threshold=2, reset_after_s=30, clock=clock
    )
    made = ChatAnswerer(
        adapter=_BrokenAdapter(_Model()),  # pyright: ignore[reportArgumentType]
        breaker=breaker,
    )
    _half_open(breaker, clock)
    with pytest.raises(RuntimeError):
        await made.complete("s", "u")
    assert breaker.acquire()[0] is True

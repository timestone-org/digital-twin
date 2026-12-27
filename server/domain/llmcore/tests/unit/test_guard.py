"""验证模型调用外壳在断路保护、失败分档、流式聚合与改写钩子上的契约。"""

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

import httpx
import httpx2
import pytest
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage
from openai import (
    APIConnectionError,
    APIStatusError,
    AuthenticationError,
    BadRequestError,
    NotFoundError,
    UnprocessableEntityError,
)

from lib.resilience import CircuitBreaker
from lib.testing.clock import FrozenClock
from llmcore import ModelChoice, ModelRejected, ModelUnavailable
from llmcore.guard import GuardedModel, ToolDecl, usage_of
from llmcore.testing import ScriptedChat, StreamingChat


def _guarded(
    model: BaseChatModel, **extra: Any
) -> tuple[GuardedModel, CircuitBreaker]:
    """构造带断路器的测试模型外壳。

    Args: model, extra。
    """
    breaker = CircuitBreaker(name="t", failure_threshold=1, reset_after_s=60)

    async def source(_choice: ModelChoice) -> BaseChatModel:
        """返回预置测试模型。

        Args: _choice。
        """
        return model

    return GuardedModel(source=source, breaker=breaker, **extra), breaker


def _auth_error() -> AuthenticationError:
    """构造模拟认证失败异常。"""
    request = httpx.Request("POST", "http://x")
    return AuthenticationError(
        "bad key", response=httpx.Response(401, request=request), body=None
    )


def _conn_error() -> APIConnectionError:
    """构造模拟连接失败异常。"""
    return APIConnectionError(request=httpx.Request("POST", "http://x"))


async def test_a_plain_reply_comes_back_as_one_ai_message() -> None:
    """验证普通调用返回单条助手消息。"""
    guarded, _ = _guarded(ScriptedChat(reply=AIMessage(content="好")))

    got = await guarded.respond(
        choice=ModelChoice(), messages=[HumanMessage(content="嗨")], tools=()
    )

    assert got.content == "好"


@pytest.mark.parametrize(
    "error",
    [
        _auth_error(),
        NotFoundError(
            "",
            response=httpx.Response(
                404, request=httpx.Request("POST", "http://x")
            ),
            body=None,
        ),
        UnprocessableEntityError(
            "",
            response=httpx.Response(
                422, request=httpx.Request("POST", "http://x")
            ),
            body=None,
        ),
    ],
)
async def test_our_own_fault_never_opens_the_breaker(
    error: APIStatusError,
) -> None:
    """验证客户端自身请求错误不会触发断路器打开。

    Args: error。
    """
    guarded, breaker = _guarded(ScriptedChat(error=error))

    with pytest.raises(ModelRejected):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.state != "open"


async def test_a_rejection_leaves_the_real_reason_in_the_log(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证请求被拒时将上游结构化原因写入日志。

    Args: caplog。
    """
    rejected = BadRequestError(
        "",
        response=httpx.Response(400, request=httpx.Request("POST", "http://x")),
        body={"error": {"type": "exceed_context_size_error", "n_ctx": 6656}},
    )
    guarded, _breaker = _guarded(ScriptedChat(error=rejected))

    with caplog.at_level("WARNING"), pytest.raises(ModelRejected):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    payloads = [getattr(one, "payload", {}) for one in caplog.records]
    rejected_log = next(
        one for one in payloads if one.get("event") == "model_call_rejected"
    )
    assert rejected_log["type"] == "exceed_context_size_error"
    assert rejected_log["n_ctx"] == "6656"


async def test_a_downstream_outage_opens_the_breaker() -> None:
    """验证下游连接故障会打开断路器。"""
    guarded, breaker = _guarded(ScriptedChat(error=_conn_error()))

    with pytest.raises(ModelUnavailable):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.state == "open"


@pytest.mark.parametrize(
    "error",
    [
        TimeoutError("private upstream"),
        httpx.ReadTimeout("private"),
        httpx2.ReadTimeout("private httpx2 timeout"),
    ],
)
async def test_stream_timeout_reports_a_safe_model_error(
    error: Exception,
) -> None:
    """验证流式超时返回安全错误提示并打开断路器。

    Args: error。
    """
    guarded, breaker = _guarded(StreamingChat(error=error))
    with pytest.raises(ModelUnavailable, match="超时") as captured:
        await guarded.respond(
            choice=ModelChoice(),
            messages=[HumanMessage(content="测试")],
            tools=(),
            on_delta=lambda *_: None,
        )
    assert captured.value.code == 52202
    assert "private" not in str(captured.value)
    assert breaker.state == "open"


@pytest.mark.parametrize(
    "error",
    [
        httpx.ReadError("private httpx read"),
        httpx2.RemoteProtocolError("private peer reset"),
        httpx2.ReadError("private socket reset"),
    ],
)
async def test_stream_transport_error_opens_breaker_with_safe_message(
    error: Exception,
) -> None:
    """验证流式传输中断返回安全错误提示并打开断路器。

    Args: error。
    """
    guarded, breaker = _guarded(StreamingChat(error=error))
    with pytest.raises(ModelUnavailable, match="中断") as captured:
        await guarded.respond(
            choice=ModelChoice(),
            messages=[HumanMessage(content="测试")],
            tools=(),
            on_delta=lambda *_: None,
        )
    assert captured.value.code == 52202
    assert "private" not in str(captured.value)
    assert breaker.state == "open"


async def test_an_open_breaker_short_circuits_without_calling() -> None:
    """验证断路器打开后直接短路且不再调用模型。"""
    model = ScriptedChat(error=_conn_error())
    guarded, _ = _guarded(model)
    with pytest.raises(ModelUnavailable):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    with pytest.raises(ModelUnavailable):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert model.calls == 1


async def test_streaming_hands_out_deltas_and_still_returns_the_whole() -> None:
    """验证流式调用边分发增量边返回完整消息。"""
    guarded, _ = _guarded(StreamingChat(parts=[("你", ""), ("好", "")]))
    seen: list[tuple[str, str]] = []

    got = await guarded.respond(
        choice=ModelChoice(),
        messages=[],
        tools=(),
        on_delta=lambda channel, text: seen.append((channel, text)),
    )

    assert got.content == "你好"
    assert [text for _, text in seen] == ["你", "好"]


async def test_streaming_keeps_tool_calls_that_arrive_in_pieces() -> None:
    """验证流式聚合保留分片到达的工具调用。"""
    guarded, _ = _guarded(
        StreamingChat(
            tool_chunks=[
                {"name": "kb.search", "args": '{"q":', "id": "c1", "index": 0},
                {"name": None, "args": '"锅炉"}', "id": None, "index": 0},
            ]
        )
    )

    got = await guarded.respond(
        choice=ModelChoice(), messages=[], tools=(), on_delta=lambda *_: None
    )

    assert [call["name"] for call in got.tool_calls] == ["kb.search"]


async def test_an_empty_stream_is_reported_not_swallowed() -> None:
    """验证空流响应抛出不可用异常而不静默吞掉。"""
    guarded, _ = _guarded(StreamingChat(parts=[]))

    with pytest.raises(ModelUnavailable):
        await guarded.respond(
            choice=ModelChoice(),
            messages=[],
            tools=(),
            on_delta=lambda *_: None,
        )


async def test_streaming_switched_off_ignores_the_sink() -> None:
    """验证关闭流式模式时忽略增量回调。"""
    guarded, _ = _guarded(StreamingChat(parts=[("好", "")]), is_streaming=False)
    seen: list[str] = []

    await guarded.respond(
        choice=ModelChoice(),
        messages=[],
        tools=(),
        on_delta=lambda _c, text: seen.append(text),
    )

    assert seen == []


@dataclass
class _Rewire:
    """记录出站与入站改写调用的测试钩子。"""

    outbound_calls: int = 0
    inbound_calls: int = 0
    seen_choice: list[ModelChoice] = field(default_factory=list[ModelChoice])

    def applies(self, choice: ModelChoice) -> bool:
        """判断是否对当前模型选择应用改写。

        Args: choice。
        """
        self.seen_choice.append(choice)
        return choice.profile == "special"

    def outbound(
        self, tools: Sequence[ToolDecl], messages: list[BaseMessage]
    ) -> tuple[list[ToolDecl], list[BaseMessage]]:
        """记录出站改写调用并透传输入。

        Args: tools, messages。
        """
        self.outbound_calls += 1
        return list(tools), messages

    def inbound(self, reply: AIMessage) -> AIMessage:
        """记录入站改写调用并透传回复。

        Args: reply。
        """
        self.inbound_calls += 1
        return reply


async def test_the_rewire_hook_runs_both_ways_only_when_it_applies() -> None:
    """验证改写钩子仅在匹配时对出入站双向生效。"""
    hook = _Rewire()
    guarded, _ = _guarded(ScriptedChat(), rewire=hook)

    await guarded.respond(
        choice=ModelChoice(profile="special"), messages=[], tools=()
    )
    await guarded.respond(
        choice=ModelChoice(profile="default"), messages=[], tools=()
    )

    assert (hook.outbound_calls, hook.inbound_calls) == (1, 1)


def test_usage_reads_the_cache_hit_count_by_its_langchain_key() -> None:
    """验证用量提取正确读取提示、缓存命中与输出计数字段。"""
    reply = AIMessage(
        content="",
        usage_metadata={
            "input_tokens": 100,
            "output_tokens": 5,
            "total_tokens": 105,
            "input_token_details": {"cache_read": 80},
        },
    )

    assert usage_of(reply) == {"prompt": 100, "cached": 80, "output": 5}


def test_no_usage_is_none_not_zero() -> None:
    """验证缺失用量元数据时返回空值而非零计数。"""
    assert usage_of(AIMessage(content="")) is None


def _bad_request() -> BadRequestError:
    """构造模拟请求非法异常。"""
    return BadRequestError(
        "",
        response=httpx.Response(400, request=httpx.Request("POST", "http://x")),
        body=None,
    )


def _half_open(source: Any) -> tuple[GuardedModel, CircuitBreaker]:
    """构造处于半开探测期的测试模型外壳与断路器。

    Args: source。
    """
    clock = FrozenClock()
    breaker = CircuitBreaker(
        name="t", failure_threshold=1, reset_after_s=60, clock=clock
    )
    breaker.record_failure()
    clock.advance(61)
    return GuardedModel(source=source, breaker=breaker), breaker


def _source_of(model: BaseChatModel) -> Any:
    """包装返回固定测试模型的来源回调。

    Args: model。
    """

    async def source(_choice: ModelChoice) -> BaseChatModel:
        """返回预置测试模型。

        Args: _choice。
        """
        return model

    return source


async def test_a_rejected_probe_does_not_wedge_the_breaker() -> None:
    """验证半开探测遇到请求被拒时不会卡死断路器。"""
    rejecting = ScriptedChat(error=_bad_request())
    guarded, breaker = _half_open(_source_of(rejecting))

    with pytest.raises(ModelRejected):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.acquire()[0] is True


async def test_a_probe_whose_source_fails_does_not_wedge_the_breaker() -> None:
    """验证半开探测在获取模型失败时释放探测名额。"""

    async def source(_choice: ModelChoice) -> BaseChatModel:
        """模拟获取模型时抛出不可用异常。

        Args: _choice。
        """
        raise ModelUnavailable("凭据不可用")

    guarded, breaker = _half_open(source)

    with pytest.raises(ModelUnavailable):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.acquire()[0] is True


async def test_a_cancelled_probe_does_not_wedge_the_breaker() -> None:
    """验证半开探测被取消时释放探测名额。"""

    async def source(_choice: ModelChoice) -> BaseChatModel:
        """模拟获取模型时触发取消。

        Args: _choice。
        """
        raise asyncio.CancelledError

    guarded, breaker = _half_open(source)

    with pytest.raises(asyncio.CancelledError):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.acquire()[0] is True


async def test_cancelling_a_call_that_is_not_the_probe_keeps_it() -> None:
    """验证取消非探测调用不会释放其他探测的租约。"""
    clock = FrozenClock()
    breaker = CircuitBreaker(
        name="t", failure_threshold=1, reset_after_s=60, clock=clock
    )
    gate = asyncio.Event()

    async def source(_choice: ModelChoice) -> BaseChatModel:
        """等待门控信号后返回模拟模型。

        Args: _choice。
        """
        await gate.wait()
        return ScriptedChat(reply=AIMessage(content="好"))

    guarded = GuardedModel(source=source, breaker=breaker)
    early = asyncio.create_task(
        guarded.respond(choice=ModelChoice(), messages=[], tools=())
    )
    await asyncio.sleep(0)
    breaker.record_failure()
    clock.advance(61)
    assert breaker.acquire()[0] is True
    early.cancel()
    with pytest.raises(asyncio.CancelledError):
        await early

    assert breaker.acquire()[0] is False


async def test_empty_stream_probe_reopens_half_open_breaker() -> None:
    """流式空响应属于上游故障，必须记录失败并重新打开半开断路器。"""
    guarded, breaker = _half_open(_source_of(StreamingChat(parts=[])))

    with pytest.raises(ModelUnavailable):
        await guarded.respond(
            choice=ModelChoice(),
            messages=[],
            tools=(),
            on_delta=lambda *_: None,
        )

    assert breaker.state == "open"
    assert breaker.acquire()[0] is False


async def test_stream_model_unavailable_reopens_half_open_breaker() -> None:
    """流式解码抛出 ModelUnavailable 时必须计入失败并重新打开断路器。"""
    guarded, breaker = _half_open(
        _source_of(StreamingChat(error=ModelUnavailable("响应不完整")))
    )

    with pytest.raises(ModelUnavailable, match="响应不完整"):
        await guarded.respond(
            choice=ModelChoice(),
            messages=[],
            tools=(),
            on_delta=lambda *_: None,
        )

    assert breaker.state == "open"
    assert breaker.acquire()[0] is False


async def test_non_ai_reply_reopens_breaker_instead_of_closing_it() -> None:
    """非助手消息回包必须在记成功前被拒并重新打开断路器。"""
    guarded, breaker = _half_open(
        _source_of(ScriptedChat(reply=HumanMessage(content="错位回包")))
    )

    with pytest.raises(ModelUnavailable, match="助手消息"):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.state == "open"
    assert breaker.acquire()[0] is False


async def test_expired_cancelled_probe_does_not_release_newer_probe() -> None:
    """已过期慢探测在取消退出时不得清掉后续已放行的新探测租约。"""
    clock = FrozenClock()
    breaker = CircuitBreaker(
        name="t", failure_threshold=1, reset_after_s=60, clock=clock
    )
    breaker.record_failure()
    clock.advance(60)
    gate = asyncio.Event()

    async def slow_source(_choice: ModelChoice) -> BaseChatModel:
        """等待门控信号以模拟慢探测调用。

        Args: _choice。
        """
        await gate.wait()
        return ScriptedChat(reply=AIMessage(content="好"))

    guarded = GuardedModel(source=slow_source, breaker=breaker)
    slow_probe = asyncio.create_task(
        guarded.respond(choice=ModelChoice(), messages=[], tools=())
    )
    await asyncio.sleep(0)
    assert breaker.acquire()[0] is False
    clock.advance(60)
    assert breaker.acquire()[0] is True
    slow_probe.cancel()
    with pytest.raises(asyncio.CancelledError):
        await slow_probe
    assert breaker.acquire()[0] is False


async def test_probe_acquired_across_cooldown_boundary_releases_on_cancel() -> (
    None
):
    """验证冷却边界处获取的探测在异常退出后归还租约。"""
    clock = FrozenClock()
    breaker = CircuitBreaker(
        name="t", failure_threshold=1, reset_after_s=60, clock=clock
    )
    breaker.record_failure()
    clock.advance(60)

    async def failing_source(_choice: ModelChoice) -> BaseChatModel:
        """模拟获取模型时抛出请求被拒异常。

        Args: _choice。
        """
        raise ModelRejected("请求体不合法")

    guarded = GuardedModel(source=failing_source, breaker=breaker)
    with pytest.raises(ModelRejected):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())
    assert breaker.acquire()[0] is True

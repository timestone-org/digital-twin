"""模型调用的外壳：断路、失败分档、流式攒回一条、线形改写的钩子。

⚠ 哪一档失败该让断路器打开，是这一层最要紧的判断：下游此刻不行（超时、5xx）
该打开；我们自己配错了（401、400）绝不能打开——打开等于把真因盖成「暂时不可用」。
助手那边另有一份把订阅账号的改写也串进来的用例；这里只验通用的那几条。
"""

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
    breaker = CircuitBreaker(name="t", failure_threshold=1, reset_after_s=60)

    async def source(_choice: ModelChoice) -> BaseChatModel:
        return model

    return GuardedModel(source=source, breaker=breaker, **extra), breaker


def _auth_error() -> AuthenticationError:
    request = httpx.Request("POST", "http://x")
    return AuthenticationError(
        "bad key", response=httpx.Response(401, request=request), body=None
    )


def _conn_error() -> APIConnectionError:
    return APIConnectionError(request=httpx.Request("POST", "http://x"))


async def test_a_plain_reply_comes_back_as_one_ai_message() -> None:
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
    guarded, breaker = _guarded(ScriptedChat(error=error))

    with pytest.raises(ModelRejected):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.state != "open"


async def test_a_rejection_leaves_the_real_reason_in_the_log(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """⚠ 界面上只有一句「模型端点认为请求不合法」，真实原因在上游的错误体里。
    实测踩过一次：一台 `n_ctx=6656` 的本地端点，检索回执一进上下文就 400，
    而日志里看不出跟长度有任何关系。"""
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
    model = ScriptedChat(error=_conn_error())
    guarded, _ = _guarded(model)
    with pytest.raises(ModelUnavailable):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    with pytest.raises(ModelUnavailable):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert model.calls == 1


async def test_streaming_hands_out_deltas_and_still_returns_the_whole() -> None:
    """⚠ 增量是顺路交出去的，不是替代品：回的仍是攒齐的那一条。"""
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
    """⚠ 自己拼字符串只能拼出正文，工具调用会整批丢掉——「只会说话不会动手」。"""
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
    """⚠ 不接住的话它会穿过整个编排层，表现为流突然断掉、界面上没有任何错。"""
    guarded, _ = _guarded(StreamingChat(parts=[]))

    with pytest.raises(ModelUnavailable):
        await guarded.respond(
            choice=ModelChoice(),
            messages=[],
            tools=(),
            on_delta=lambda *_: None,
        )


async def test_streaming_switched_off_ignores_the_sink() -> None:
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
    """记账的假改写：出去时给每个工具名加后缀，回来时去掉。"""

    outbound_calls: int = 0
    inbound_calls: int = 0
    seen_choice: list[ModelChoice] = field(default_factory=list[ModelChoice])

    def applies(self, choice: ModelChoice) -> bool:
        self.seen_choice.append(choice)
        return choice.profile == "special"

    def outbound(
        self, tools: Sequence[ToolDecl], messages: list[BaseMessage]
    ) -> tuple[list[ToolDecl], list[BaseMessage]]:
        self.outbound_calls += 1
        return list(tools), messages

    def inbound(self, reply: AIMessage) -> AIMessage:
        self.inbound_calls += 1
        return reply


async def test_the_rewire_hook_runs_both_ways_only_when_it_applies() -> None:
    """⚠ 两头都要改：只改出去的那一头，回来的调用名对不上注册表。"""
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
    """⚠ 映法一变这里静默变成 0，而 0 与「真的一次都没命中」长得一模一样。"""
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
    assert usage_of(AIMessage(content="")) is None


def _bad_request() -> BadRequestError:
    return BadRequestError(
        "",
        response=httpx.Response(400, request=httpx.Request("POST", "http://x")),
        body=None,
    )


def _half_open(source: Any) -> tuple[GuardedModel, CircuitBreaker]:
    """断路器已打开、冷却已过：下一次调用就是那唯一的探测。"""
    clock = FrozenClock()
    breaker = CircuitBreaker(
        name="t", failure_threshold=1, reset_after_s=60, clock=clock
    )
    breaker.record_failure()
    clock.advance(61)
    return GuardedModel(source=source, breaker=breaker), breaker


def _source_of(model: BaseChatModel) -> Any:
    async def source(_choice: ModelChoice) -> BaseChatModel:
        return model

    return source


async def test_a_rejected_probe_does_not_wedge_the_breaker() -> None:
    """⚠ 探测撞上 400 时什么都不记的话，断路器会一直半开着、谁都放不过去。"""
    rejecting = ScriptedChat(error=_bad_request())
    guarded, breaker = _half_open(_source_of(rejecting))

    with pytest.raises(ModelRejected):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.allow() is True


async def test_a_probe_whose_source_fails_does_not_wedge_the_breaker() -> None:
    async def source(_choice: ModelChoice) -> BaseChatModel:
        raise ModelUnavailable("凭据不可用")

    guarded, breaker = _half_open(source)

    with pytest.raises(ModelUnavailable):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.allow() is True


async def test_a_cancelled_probe_does_not_wedge_the_breaker() -> None:
    """用户按了停止：探测被取消，下一次调用得接着探。"""

    async def source(_choice: ModelChoice) -> BaseChatModel:
        raise asyncio.CancelledError

    guarded, breaker = _half_open(source)

    with pytest.raises(asyncio.CancelledError):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.allow() is True


async def test_cancelling_a_call_that_is_not_the_probe_keeps_it() -> None:
    """⚠ 合上时就发出去的调用被取消，不能把别人手上的探测一起交还。"""
    clock = FrozenClock()
    breaker = CircuitBreaker(
        name="t", failure_threshold=1, reset_after_s=60, clock=clock
    )
    gate = asyncio.Event()

    async def source(_choice: ModelChoice) -> BaseChatModel:
        await gate.wait()
        return ScriptedChat(reply=AIMessage(content="好"))

    guarded = GuardedModel(source=source, breaker=breaker)
    early = asyncio.create_task(
        guarded.respond(choice=ModelChoice(), messages=[], tools=())
    )
    await asyncio.sleep(0)
    breaker.record_failure()
    clock.advance(61)
    assert breaker.allow() is True
    early.cancel()
    with pytest.raises(asyncio.CancelledError):
        await early

    assert breaker.allow() is False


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
    assert breaker.allow() is False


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
    assert breaker.allow() is False


async def test_non_ai_reply_reopens_breaker_instead_of_closing_it() -> None:
    """非助手消息回包必须在记成功前被拒并重新打开断路器。"""
    guarded, breaker = _half_open(
        _source_of(ScriptedChat(reply=HumanMessage(content="错位回包")))
    )

    with pytest.raises(ModelUnavailable, match="助手消息"):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())

    assert breaker.state == "open"
    assert breaker.allow() is False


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
        await gate.wait()
        return ScriptedChat(reply=AIMessage(content="好"))

    guarded = GuardedModel(source=slow_source, breaker=breaker)
    slow_probe = asyncio.create_task(
        guarded.respond(choice=ModelChoice(), messages=[], tools=())
    )
    await asyncio.sleep(0)
    assert breaker.allow() is False
    # 探测租期到期后新探测接管租约
    clock.advance(60)
    assert breaker.allow() is True
    # 慢探测被取消退出，不能把新探测的租约一并释放
    slow_probe.cancel()
    with pytest.raises(asyncio.CancelledError):
        await slow_probe
    assert breaker.allow() is False


async def test_probe_acquired_across_cooldown_boundary_releases_on_cancel() -> (
    None
):
    """即使冷却刚在 guard 单次读表时到期，探测取消后仍会立即归还租约。"""
    clock = FrozenClock()
    breaker = CircuitBreaker(
        name="t", failure_threshold=1, reset_after_s=60, clock=clock
    )
    breaker.record_failure()
    clock.advance(60)

    async def failing_source(_choice: ModelChoice) -> BaseChatModel:
        raise ModelRejected("请求体不合法")

    guarded = GuardedModel(source=failing_source, breaker=breaker)
    with pytest.raises(ModelRejected):
        await guarded.respond(choice=ModelChoice(), messages=[], tools=())
    assert breaker.allow() is True

"""验证模型调用外壳的失败分档、断路器隔离、流式输出与工具名改写契约。"""

import httpx
import pytest
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, HumanMessage
from openai import (
    APIConnectionError,
    APITimeoutError,
    AuthenticationError,
    BadRequestError,
    OpenAIError,
    PermissionDeniedError,
    RateLimitError,
)

from ai_assistant.llm import (
    GuardedModel,
    ModelRejected,
    ModelUnavailable,
)
from ai_assistant.llm.codex import CodexRewire
from ai_assistant.llm.ports import ModelChoice
from lib.resilience import CircuitBreaker
from lib.testing.clock import FrozenClock
from llmcore.guard import usage_of
from llmcore.testing import ScriptedChat, StreamingChat, asks

THRESHOLD = 2  # 断路器触发阈值
CODEX_ID = "8f0c1e3a-0000-7000-8000-000000000001"  # 订阅账号测试档位标识


RESET_AFTER_S = 30.0  # 断路器恢复窗口秒数


def _guarded(
    model: BaseChatModel, clock: FrozenClock | None = None
) -> tuple[GuardedModel, CircuitBreaker]:
    """构造挂载断路器的受保护模型实例。

    Args: model, clock。
    """
    breaker = CircuitBreaker(
        name="model",
        failure_threshold=THRESHOLD,
        reset_after_s=RESET_AFTER_S,
        clock=clock or FrozenClock(),
    )

    async def source(_choice: ModelChoice) -> BaseChatModel:
        """返回测试指定的模型实例。

        Args: _choice。
        """
        return model

    return (
        GuardedModel(
            source=source,
            breaker=breaker,
            rewire=CodexRewire(is_codex=lambda one: one == CODEX_ID),
        ),
        breaker,
    )


async def _respond(guarded: GuardedModel) -> AIMessage:
    """发起一次默认参数的非流式模型调用。

    Args: guarded。
    """
    return await guarded.respond(
        choice=ModelChoice(),
        messages=[HumanMessage(content="你好")],
        tools=[],
    )


def _request() -> httpx.Request:
    """构造测试用 HTTP 请求对象。"""
    return httpx.Request("POST", "http://model.test/v1/chat/completions")


def _response(status: int) -> httpx.Response:
    """构造指定状态码的测试用 HTTP 响应对象。

    Args: status。
    """
    return httpx.Response(status_code=status, request=_request())


async def test_a_normal_reply_comes_back_and_keeps_the_breaker_closed() -> None:
    """验证正常响应返回内容且断路器保持闭合。"""
    guarded, breaker = _guarded(ScriptedChat(reply=AIMessage(content="好")))
    reply = await _respond(guarded)
    assert reply.content == "好"
    assert breaker.state == "closed"


async def test_a_timeout_is_reported_as_unavailable() -> None:
    """验证超时异常被映射为模型不可用错误。"""
    guarded, _ = _guarded(ScriptedChat(error=APITimeoutError(_request())))
    with pytest.raises(ModelUnavailable):
        await _respond(guarded)


async def test_repeated_timeouts_open_the_breaker() -> None:
    """验证连续超时达到阈值后打开断路器。"""
    guarded, breaker = _guarded(ScriptedChat(error=APITimeoutError(_request())))
    for _ in range(THRESHOLD):
        with pytest.raises(ModelUnavailable):
            await _respond(guarded)
    assert breaker.state == "open"


async def test_a_connection_failure_counts_toward_the_breaker() -> None:
    """验证连接失败计入断路器并在达到阈值后打开。"""
    guarded, breaker = _guarded(
        ScriptedChat(error=APIConnectionError(request=_request()))
    )
    for _ in range(THRESHOLD):
        with pytest.raises(ModelUnavailable):
            await _respond(guarded)
    assert breaker.state == "open"


async def test_rate_limiting_counts_toward_the_breaker() -> None:
    """验证限流错误计入断路器并在达到阈值后打开。"""
    error = RateLimitError("慢一点", response=_response(429), body=None)
    guarded, breaker = _guarded(ScriptedChat(error=error))
    for _ in range(THRESHOLD):
        with pytest.raises(ModelUnavailable):
            await _respond(guarded)
    assert breaker.state == "open"


async def test_bad_credentials_never_open_the_breaker() -> None:
    """验证鉴权失败被拒绝且不触发断路器打开。"""
    error = AuthenticationError("凭据不对", response=_response(401), body=None)
    guarded, breaker = _guarded(ScriptedChat(error=error))
    for _ in range(THRESHOLD + 2):
        with pytest.raises(ModelRejected):
            await _respond(guarded)
    assert breaker.state == "closed"


async def test_a_malformed_request_never_opens_the_breaker() -> None:
    """验证参数错误被拒绝且不触发断路器打开。"""
    error = BadRequestError("参数不对", response=_response(400), body=None)
    guarded, breaker = _guarded(ScriptedChat(error=error))
    for _ in range(THRESHOLD + 2):
        with pytest.raises(ModelRejected):
            await _respond(guarded)
    assert breaker.state == "closed"


async def test_an_open_breaker_short_circuits_without_calling_the_model() -> (
    None
):
    """验证断路器打开后直接短路且不再调用底层模型。"""
    model = ScriptedChat(error=APITimeoutError(_request()))
    guarded, _ = _guarded(model)
    for _ in range(THRESHOLD):
        with pytest.raises(ModelUnavailable):
            await _respond(guarded)
    calls_before = model.calls
    with pytest.raises(ModelUnavailable):
        await _respond(guarded)
    assert model.calls == calls_before


async def test_a_recovery_closes_the_breaker_again() -> None:
    """验证恢复窗口过后请求成功会重新闭合断路器。"""
    clock = FrozenClock()
    model = ScriptedChat(error=APITimeoutError(_request()))
    guarded, breaker = _guarded(model, clock)
    for _ in range(THRESHOLD):
        with pytest.raises(ModelUnavailable):
            await _respond(guarded)
    assert breaker.state == "open"

    clock.advance(RESET_AFTER_S)
    model.error = None
    model.reply = AIMessage(content="回来了")
    reply = await _respond(guarded)

    assert reply.content == "回来了"
    assert breaker.state == "closed"


async def test_a_forbidden_call_is_rejected_without_opening_the_breaker() -> (
    None
):
    """验证权限拒绝错误被拒绝且不打开断路器。"""
    error = PermissionDeniedError("不允许", response=_response(403), body=None)
    guarded, breaker = _guarded(ScriptedChat(error=error))
    with pytest.raises(ModelRejected):
        await _respond(guarded)
    assert breaker.state == "closed"


async def test_a_reply_that_is_not_an_assistant_message_is_refused() -> None:
    """验证非助手消息类型的返回值被判定为不可用。"""
    guarded, _ = _guarded(
        ScriptedChat(reply=HumanMessage(content="我不是助手"))
    )
    with pytest.raises(ModelUnavailable):
        await _respond(guarded)


async def test_an_unclassified_failure_still_reads_as_unavailable() -> None:
    """验证未分类异常被映射为带原因的不可用错误且不打开断路器。"""
    guarded, breaker = _guarded(ScriptedChat(error=OpenAIError("说不清")))
    with pytest.raises(ModelUnavailable) as error:
        await _respond(guarded)
    assert str(error.value)
    assert breaker.state == "closed"


async def _stream(
    guarded: GuardedModel, sink: list[tuple[str, str]]
) -> AIMessage:
    """发起流式调用并收集增量输出片段。

    Args: guarded, sink。
    """
    return await guarded.respond(
        choice=ModelChoice(),
        messages=[HumanMessage(content="你好")],
        tools=[],
        on_delta=lambda channel, text: sink.append((channel, text)),
    )


async def test_streaming_hands_every_block_to_the_sink() -> None:
    """验证流式输出按顺序将思考与正文增量交给回调。"""
    guarded, _ = _guarded(
        StreamingChat(parts=[("好的", "先查点位"), ("，我来绑", "")])
    )
    seen: list[tuple[str, str]] = []
    reply = await _stream(guarded, seen)

    assert seen == [
        ("reasoning", "先查点位"),
        ("text", "好的"),
        ("text", "，我来绑"),
    ]
    assert reply.content == "好的，我来绑"


async def test_streaming_still_assembles_the_tool_calls() -> None:
    """验证流式调用完整聚合分片工具调用。"""
    guarded, _ = _guarded(
        StreamingChat(
            parts=[("", "")],
            tool_chunks=[
                {
                    "name": "points.search",
                    "args": '{"keyword":"温度"}',
                    "id": "c1",
                    "index": 0,
                }
            ],
        )
    )
    reply = await _stream(guarded, [])

    assert [call["name"] for call in reply.tool_calls] == ["points.search"]


async def test_turning_streaming_off_ignores_the_sink() -> None:
    """验证关闭流式时忽略增量回调并正常返回完整响应。"""
    model = StreamingChat(parts=[("好的", "先查点位")])
    breaker = CircuitBreaker(
        name="model",
        failure_threshold=THRESHOLD,
        reset_after_s=RESET_AFTER_S,
        clock=FrozenClock(),
    )

    async def source(_choice: ModelChoice) -> BaseChatModel:
        """返回预设的流式模型替身。

        Args: _choice。
        """
        return model

    guarded = GuardedModel(source=source, breaker=breaker, is_streaming=False)
    seen: list[tuple[str, str]] = []
    reply = await _stream(guarded, seen)

    assert seen == []
    assert reply.content == "好的"


async def test_a_stream_that_fails_is_still_classified() -> None:
    """验证流式调用失败按同类规则计入断路器。"""
    guarded, breaker = _guarded(
        StreamingChat(parts=[], error=APIConnectionError(request=_request()))
    )

    for _ in range(THRESHOLD):
        with pytest.raises(ModelUnavailable):
            await _stream(guarded, [])

    assert breaker.state == "open"


async def test_a_stream_that_says_nothing_is_not_an_empty_bubble() -> None:
    """验证空流响应被判定为模型不可用错误。"""
    guarded, _ = _guarded(StreamingChat(parts=[]))

    with pytest.raises(ModelUnavailable):
        await _stream(guarded, [])


def test_usage_reads_the_cache_hit_off_a_reply() -> None:
    """验证用量解析能正确提取缓存命中令牌数。"""
    reply = AIMessage(
        content="好的",
        usage_metadata={
            "input_tokens": 5000,
            "output_tokens": 40,
            "total_tokens": 5040,
            "input_token_details": {"cache_read": 4608},
        },
    )

    assert usage_of(reply) == {"prompt": 5000, "cached": 4608, "output": 40}


def test_a_reply_without_usage_is_not_a_failure() -> None:
    """验证缺少用量元数据的响应解析结果为 None。"""
    assert usage_of(AIMessage(content="好的")) is None


async def test_the_subscription_route_swaps_the_dots_out_and_back() -> None:
    """验证订阅路线对工具名点号执行双向编码与还原。"""
    model = ScriptedChat(reply=asks("points__search", "c1"))
    guarded, _ = _guarded(model)

    answer = await guarded.respond(
        choice=ModelChoice(profile=CODEX_ID),
        messages=[HumanMessage(content="找点位"), asks("skills.load", "c0")],
        tools=[{"type": "function", "function": {"name": "points.search"}}],
    )

    sent = model.bound[0]
    assert isinstance(sent, dict)
    assert sent["function"]["name"] == "points__search"
    said = model.seen[0][1]
    assert isinstance(said, AIMessage)
    assert said.tool_calls[0]["name"] == "skills__load"
    assert answer.tool_calls[0]["name"] == "points.search"


async def test_the_pay_per_token_route_keeps_the_names_as_they_are() -> None:
    """验证按量计费路线保留工具名中的点号不做替换。"""
    model = ScriptedChat(reply=asks("points.search", "c1"))
    guarded, _ = _guarded(model)

    answer = await guarded.respond(
        choice=ModelChoice(),
        messages=[HumanMessage(content="找点位")],
        tools=[{"type": "function", "function": {"name": "points.search"}}],
    )

    sent = model.bound[0]
    assert isinstance(sent, dict)
    assert sent["function"]["name"] == "points.search"
    assert answer.tool_calls[0]["name"] == "points.search"


_Breakers = dict[tuple[str, str], CircuitBreaker]


def _two_kind_guard() -> tuple[GuardedModel, _Breakers]:
    """构造为对话与视觉用途分别配置断路器的受保护模型。"""
    breakers = {
        ("default", kind): CircuitBreaker(
            name=f"model:default:{kind}",
            failure_threshold=THRESHOLD,
            reset_after_s=RESET_AFTER_S,
            clock=FrozenClock(),
        )
        for kind in ("chat", "vision")
    }

    broken = ScriptedChat(
        reply=AIMessage(content=""),
        error=APIConnectionError(request=httpx.Request("POST", "http://x")),
    )

    async def source(_choice: ModelChoice) -> BaseChatModel:
        """返回模拟故障的模型实例。

        Args: _choice。
        """
        return broken

    guarded = GuardedModel(
        source=source,
        breaker=breakers[("default", "chat")],
        breakers=breakers,
    )
    return guarded, breakers


# fmt: off
async def test_a_broken_vision_endpoint_does_not_short_circuit_the_chat_one(
) -> None:
    """验证视觉用途断路器打开不影响同一路线的对话用途。"""
    guarded, breakers = _two_kind_guard()

    for _ in range(THRESHOLD):
        with pytest.raises(ModelUnavailable):
            await guarded.respond(
                choice=ModelChoice(kind="vision"),
                messages=[HumanMessage(content="看图")],
                tools=[],
            )

    assert breakers[("default", "vision")].state == "open"
    assert breakers[("default", "chat")].state == "closed"
# fmt: on

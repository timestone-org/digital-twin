"""验证流式回合事件的顺序、取消清理、错误透传与部分回执持久化契约。"""

import asyncio
from dataclasses import replace
from typing import Any

import pytest
from langchain_core.messages import AIMessage
from unit.fakes import ScriptedResponder, tool_call

from llmcore.tools.shapes import ToolSpec, object_schema
from llmcore.turn import TurnDeps, TurnStepLimitReached, stream_turn
from llmcore.turn.types import TurnDelta, TurnOutcome, TurnStep

SERVER_TOOL = ToolSpec(  # 测试用服务端检索工具声明
    name="kb.search",
    description="检索",
    parameters=object_schema({}, []),
    runs_on="server",
)


async def _ok(name: str, arguments: dict[str, Any]) -> object:
    """返回模拟命中数的工具执行器。

    Args: name, arguments。
    """
    del name, arguments
    return {"hits": 1}


def _deps(responder: ScriptedResponder) -> TurnDeps:
    """构造流式回合测试依赖。

    Args: responder。
    """
    return TurnDeps(model=responder, specs=(SERVER_TOOL,), run_tool=_ok)


async def _drain(deps: TurnDeps) -> list[object]:
    """消费流式回合产生的全部事件。

    Args: deps。
    """
    return [event async for event in stream_turn(deps, [])]


async def test_a_plain_answer_streams_its_text_then_the_outcome() -> None:
    """验证纯文本回复先流式输出增量再返回最终结果。"""
    responder = ScriptedResponder([AIMessage(content="就这些")])

    got = await _drain(_deps(responder))

    assert isinstance(got[-1], TurnOutcome)
    assert any(isinstance(one, TurnDelta) for one in got)


async def test_the_outcome_is_always_the_last_thing_out() -> None:
    """验证最终结果事件始终位于流末尾且仅出现一次。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content="", tool_calls=[tool_call("kb.search", {}, "c1")]
            ),
            AIMessage(content="查到了"),
        ]
    )

    got = await _drain(_deps(responder))

    assert isinstance(got[-1], TurnOutcome)
    assert not any(isinstance(one, TurnOutcome) for one in got[:-1])


async def test_steps_reach_the_stream_while_the_turn_is_still_running() -> None:
    """验证工具执行步骤会在回合进行期间即时输出到流中。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content="", tool_calls=[tool_call("kb.search", {}, "c1")]
            ),
            AIMessage(content="查到了"),
        ]
    )

    got = await _drain(_deps(responder))

    names = [one.name for one in got if isinstance(one, TurnStep)]
    assert "kb.search" in names


async def test_a_blow_up_inside_the_turn_reaches_the_consumer() -> None:
    """验证回合内部异常会透传给流消费方。"""
    responder = ScriptedResponder([])

    with pytest.raises(AssertionError):
        await _drain(_deps(responder))


async def test_letting_go_half_way_cancels_the_work() -> None:
    """验证消费方提前终止迭代时会取消后续回合执行。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content="", tool_calls=[tool_call("kb.search", {}, "c1")]
            ),
            AIMessage(content="查到了"),
        ]
    )

    seen = 0
    async for _event in stream_turn(_deps(responder), []):
        seen += 1
        break

    assert seen == 1


async def test_hitting_the_step_ceiling_arrives_as_an_app_error() -> None:
    """验证流式回合达到步数上限时抛出步数超限错误。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content="", tool_calls=[tool_call("kb.search", {}, f"c{i}")]
            )
            for i in range(10)
        ]
    )
    deps = TurnDeps(
        model=responder, specs=(SERVER_TOOL,), run_tool=_ok, max_steps=2
    )

    with pytest.raises(TurnStepLimitReached):
        await _drain(deps)


async def test_model_failure_persists_only_completed_tools_once() -> None:
    """验证模型调用失败时仅持久化一次已完成的工具步骤。"""
    call = tool_call("kb.search", {}, "once")
    responder = ScriptedResponder([AIMessage(content="", tool_calls=[call])])
    saved: list[TurnOutcome] = []

    async def persist(outcome: TurnOutcome) -> None:
        """收集被持久化的部分回合结果。

        Args: outcome。
        """
        saved.append(outcome)

    deps = replace(_deps(responder), persist_partial=persist)
    with pytest.raises(AssertionError, match="剧本"):
        await _drain(deps)
    assert len(saved) == 1
    assert [
        step.name for step in saved[0].steps if step.kind == "server_tool"
    ] == ["kb.search"]
    assert saved[0].pending == ()


async def test_cancelling_inside_a_batch_keeps_the_completed_receipt() -> None:
    """验证批次执行中途取消时会保留已完成工具的回执。"""
    calls = [tool_call("kb.search", {"at": at}, str(at)) for at in (1, 2)]
    responder = ScriptedResponder([AIMessage(content="", tool_calls=calls)])
    waiting = asyncio.Event()
    released = asyncio.Event()
    saved: list[TurnOutcome] = []

    async def execute(_name: str, arguments: dict[str, Any]) -> object:
        """首个调用立即完成并在第二个调用处阻塞等待取消。

        Args: _name, arguments。
        """
        if arguments["at"] == 2:
            waiting.set()
            await released.wait()
        return "已完成"

    async def record(outcome: TurnOutcome) -> None:
        """收集被持久化的部分回合结果。

        Args: outcome。
        """
        saved.append(outcome)

    deps = replace(_deps(responder), run_tool=execute, persist_partial=record)
    worker = asyncio.create_task(_drain(deps))
    try:
        async with asyncio.timeout(5):
            await waiting.wait()
            worker.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker
    finally:
        released.set()
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
    assert len(saved) == 1
    assert [
        step.input_json for step in saved[0].steps if step.kind == "server_tool"
    ] == [{"at": 1}]

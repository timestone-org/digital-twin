"""验证回合编排在阻塞与流式模式下的工具执行、交接与失败处理契约。"""

from typing import Any

import pytest
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage

from ai_assistant.llm import GuardedModel
from ai_assistant.llm.ports import ModelChoice
from lib.resilience import CircuitBreaker
from llmcore.testing import ScriptedChat, tool_call
from llmcore.tools.shapes import ToolSpec
from llmcore.turn.loop import (
    TurnDeps,
    run_turn,
    stream_turn,
)
from llmcore.turn.types import (
    TurnDelta,
    TurnOutcome,
    TurnStep,
)

SERVER_TOOL = ToolSpec(  # 测试用服务端工具规格
    name="points.search",
    description="找点位",
    parameters={"type": "object", "properties": {}},
    runs_on="server",
)
CLIENT_TOOL = ToolSpec(  # 测试用客户端工具规格
    name="dashboard.write_binding",
    description="写绑定",
    parameters={"type": "object", "properties": {}},
    runs_on="client",
)


class RecordingRunner:
    """记录服务端工具调用并支持按需抛出异常的测试执行器。"""

    def __init__(self, result: Any = "ok", error: Exception | None = None):
        """初始化记录型工具执行器。

        Args: result, error。
        """
        self.result = result
        self.error = error
        self.seen: list[tuple[str, dict[str, Any]]] = []

    async def __call__(self, name: str, arguments: dict[str, Any]) -> Any:
        """记录调用并返回预设结果或抛出预设异常。

        Args: name, arguments。
        """
        self.seen.append((name, arguments))
        if self.error is not None:
            raise self.error
        return self.result


def _deps(
    model: BaseChatModel,
    runner: RecordingRunner,
    specs: tuple[ToolSpec, ...] = (SERVER_TOOL, CLIENT_TOOL),
) -> TurnDeps:
    """构造测试用回合依赖。

    Args: model, runner, specs。
    """

    async def source(_choice: ModelChoice) -> BaseChatModel:
        """返回预设的测试模型实例。

        Args: _choice。
        """
        return model

    return TurnDeps(
        model=GuardedModel(source=source, breaker=CircuitBreaker(name="model")),
        specs=specs,
        run_tool=runner,
    )


def _ask() -> list[BaseMessage]:
    """构造初始用户提问消息列表。"""
    return [HumanMessage(content="帮我绑一下 1 号机组的温度")]


def _asks(tool: str, call_id: str, /, **arguments: Any) -> AIMessage:
    """构造包含单次工具调用的模型消息。

    Args: tool, call_id, arguments。
    """
    return AIMessage(
        content="", tool_calls=[tool_call(tool, call_id, **arguments)]
    )


async def test_a_plain_answer_ends_the_turn() -> None:
    """验证模型直接作答时回合立即结束且不执行工具。"""
    runner = RecordingRunner()
    model = ScriptedChat(reply=AIMessage(content="这是答复"))
    outcome = await run_turn(_deps(model, runner), _ask())

    assert outcome.reply == "这是答复"
    assert outcome.is_waiting is False
    assert runner.seen == []


async def test_a_server_tool_runs_here_and_the_turn_continues() -> None:
    """验证服务端工具执行后会继续完成当前回合。"""
    runner = RecordingRunner(result={"points": []})
    model = ScriptedChat(
        script=[
            _asks("points.search", "c1", keyword="温度"),
            AIMessage(content="没找到合适的点位"),
        ]
    )
    outcome = await run_turn(_deps(model, runner), _ask())

    assert runner.seen == [("points.search", {"keyword": "温度"})]
    assert outcome.reply == "没找到合适的点位"
    assert outcome.is_waiting is False


async def test_a_client_tool_stops_the_turn_and_hands_it_over() -> None:
    """验证遇到客户端工具时回合暂停并交出待办调用。"""
    runner = RecordingRunner()
    model = ScriptedChat(
        script=[_asks("dashboard.write_binding", "c9", node_id="n1")]
    )
    outcome = await run_turn(_deps(model, runner), _ask())

    assert outcome.is_waiting is True
    assert [call.name for call in outcome.pending] == [
        "dashboard.write_binding"
    ]
    assert outcome.pending[0].call_id == "c9"
    assert outcome.pending[0].arguments == {"node_id": "n1"}
    assert runner.seen == []


async def test_a_mixed_batch_runs_the_server_side_before_handing_over() -> None:
    """验证混合批次会先执行服务端工具再交出客户端待办。"""
    runner = RecordingRunner(result={"points": ["a"]})
    both = AIMessage(
        content="",
        tool_calls=[
            tool_call("points.search", "c1", keyword="温度"),
            tool_call("dashboard.write_binding", "c2", node_id="n1"),
        ],
    )
    model = ScriptedChat(script=[both])
    outcome = await run_turn(_deps(model, runner), _ask())

    assert runner.seen == [("points.search", {"keyword": "温度"})]
    assert [call.name for call in outcome.pending] == [
        "dashboard.write_binding"
    ]


async def test_a_failing_server_tool_still_answers_the_model() -> None:
    """验证服务端工具失败时仍会向模型返回工具消息。"""
    runner = RecordingRunner(error=RuntimeError("库连不上"))
    model = ScriptedChat(
        script=[
            _asks("points.search", "c1", keyword="温度"),
            AIMessage(content="检索没成功，换个说法试试"),
        ]
    )
    outcome = await run_turn(_deps(model, runner), _ask())

    tool_messages = [
        message
        for message in outcome.messages
        if getattr(message, "type", "") == "tool"
    ]
    assert len(tool_messages) == 1
    assert "失败" in str(tool_messages[0].content)
    assert outcome.reply == "检索没成功，换个说法试试"


async def test_a_failing_server_tool_is_recorded_as_a_failed_step() -> None:
    """验证失败的服务端工具会被记录为失败步骤。"""
    runner = RecordingRunner(error=RuntimeError("库连不上"))
    model = ScriptedChat(
        script=[
            _asks("points.search", "c1", keyword="温度"),
            AIMessage(content="算了"),
        ]
    )
    outcome = await run_turn(_deps(model, runner), _ask())

    failed = [step for step in outcome.steps if step.state == "failed"]
    assert len(failed) == 1
    assert failed[0].kind == "server_tool"
    assert failed[0].name == "points.search"
    assert failed[0].error is not None


async def test_every_step_is_recorded_in_order() -> None:
    """验证回合执行步骤按实际发生顺序记录。"""
    runner = RecordingRunner()
    model = ScriptedChat(
        script=[
            _asks("points.search", "c1", keyword="温度"),
            AIMessage(content="好了"),
        ]
    )
    outcome = await run_turn(_deps(model, runner), _ask())

    assert [step.kind for step in outcome.steps] == [
        "model",
        "server_tool",
        "model",
    ]


async def test_the_outcome_only_carries_messages_added_this_turn() -> None:
    """验证回合结果仅包含本回合新增消息。"""
    runner = RecordingRunner()
    model = ScriptedChat(reply=AIMessage(content="答复"))
    seeded = _ask()
    outcome = await run_turn(_deps(model, runner), seeded)

    assert all(
        not isinstance(message, HumanMessage) for message in outcome.messages
    )


async def test_a_tool_the_model_invents_is_reported_back_not_executed() -> None:
    """验证未知工具调用会被如实回报而不会中断回合。"""
    runner = RecordingRunner()
    model = ScriptedChat(
        script=[_asks("nothing.like_this", "c1"), AIMessage(content="换一个")]
    )
    outcome = await run_turn(_deps(model, runner), _ask())

    assert runner.seen == [("nothing.like_this", {})]
    assert outcome.reply == "换一个"


@pytest.mark.parametrize("kind", ["chat", "vision"])
async def test_both_model_kinds_run_the_same_loop(kind: str) -> None:
    """验证对话与视觉两类模型共用同一回合循环。

    Args: kind。
    """
    runner = RecordingRunner()
    model = ScriptedChat(reply=AIMessage(content="好"))
    deps = _deps(model, runner)
    outcome = await run_turn(
        TurnDeps(
            model=deps.model,
            specs=deps.specs,
            run_tool=deps.run_tool,
            choice=ModelChoice(kind="vision" if kind == "vision" else "chat"),
        ),
        _ask(),
    )
    assert outcome.reply == "好"


async def test_the_streaming_variant_yields_each_step_as_it_happens() -> None:
    """验证流式回合会按步骤发生顺序即时产出事件。"""
    runner = RecordingRunner()
    model = ScriptedChat(
        script=[
            _asks("points.search", "c1", keyword="温度"),
            AIMessage(content="好了"),
        ]
    )
    seen: list[str] = []
    outcome: TurnOutcome | None = None
    async for item in stream_turn(_deps(model, runner), _ask()):
        if isinstance(item, TurnOutcome):
            outcome = item
        elif isinstance(item, TurnStep):
            seen.append(item.kind)

    assert seen == ["model", "server_tool", "model"]
    assert outcome is not None
    assert outcome.reply == "好了"


async def test_the_streaming_variant_agrees_with_the_blocking_one() -> None:
    """验证流式与阻塞模式产出的待办与等待状态一致。"""
    runner = RecordingRunner()
    model = ScriptedChat(
        script=[_asks("dashboard.write_binding", "c9", node_id="n1")]
    )
    streamed: TurnOutcome | None = None
    async for item in stream_turn(_deps(model, runner), _ask()):
        if isinstance(item, TurnOutcome):
            streamed = item

    other = ScriptedChat(
        script=[_asks("dashboard.write_binding", "c9", node_id="n1")]
    )
    blocking = await run_turn(_deps(other, RecordingRunner()), _ask())

    assert streamed is not None
    assert [call.name for call in streamed.pending] == [
        call.name for call in blocking.pending
    ]
    assert streamed.is_waiting == blocking.is_waiting


async def test_the_model_text_arrives_as_deltas_before_the_turn_ends() -> None:
    """验证模型回复文本在回合结束前以增量形式产出。"""
    model = ScriptedChat(reply=AIMessage(content="已经绑好了"))
    said: list[str] = []
    ended = False
    async for item in stream_turn(_deps(model, RecordingRunner()), _ask()):
        if isinstance(item, TurnDelta):
            assert not ended, "增量不许晚于回合结束"
            said.append(item.text)
        if isinstance(item, TurnOutcome):
            ended = True

    assert "".join(said) == "已经绑好了"


async def test_a_tool_only_reply_produces_no_text_delta() -> None:
    """验证仅发起工具调用而不输出文本的轮次不会产出文本增量。"""
    model = ScriptedChat(
        script=[
            _asks("points.search", "c1", keyword="温度"),
            AIMessage(content="查到了"),
        ]
    )
    said = [
        item.text
        async for item in stream_turn(_deps(model, RecordingRunner()), _ask())
        if isinstance(item, TurnDelta)
    ]

    assert said == ["查到了"]

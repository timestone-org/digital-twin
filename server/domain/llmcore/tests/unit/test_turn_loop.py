"""验证回合循环与产品无关的工具分派、错误隔离、预算收紧及上限契约。"""

import json
from dataclasses import replace
from typing import Any

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from unit.fakes import ScriptedResponder, tool_call

from llmcore import testing as llm_testing
from llmcore.testing import run_turn
from llmcore.tools.shapes import ToolSpec
from llmcore.turn import (
    DEFAULT_MAX_STEPS,
    DEFAULT_MAX_TOOL_RESULT_CHARS,
    MIN_TOOL_RESULT_CHARS,
    ServerToolRunner,
    TurnDeps,
    TurnStepLimitReached,
)
from llmcore.turn.exclusive import isolate_exclusive_call

SERVER_TOOL = ToolSpec(  # 测试用服务端检索工具声明
    name="kb.search",
    description="检索",
    parameters={"type": "object", "properties": {}},
    runs_on="server",
)
CLIENT_TOOL = ToolSpec(  # 测试用客户端反问工具声明
    name="user.ask",
    description="反问",
    parameters={"type": "object", "properties": {}},
    runs_on="client",
)


async def test_model_receives_compact_page_with_exact_continuation() -> None:
    """验证模型收到紧凑分页结果且保留完整续查标记。"""
    output = {
        "items": [
            {"node_key": f"temperature.{index}", "display_name": "工房温度"}
            for index in range(20)
        ],
        "total": 46,
        "has_more": True,
        "next_page": 2,
    }
    responder = ScriptedResponder(
        [
            AIMessage(content="", tool_calls=[tool_call("kb.search", {}, "p")]),
            AIMessage(content="继续查询"),
        ]
    )

    async def run_tool(name: str, arguments: dict[str, Any]) -> object:
        """返回预设分页结果。

        Args: name, arguments。
        """
        del name, arguments
        return output

    outcome = await run_turn(_deps(responder, run_tool), [])
    text = next(
        str(message.content)
        for message in outcome.messages
        if isinstance(message, ToolMessage)
    )

    assert len(text) < len(json.dumps(output, ensure_ascii=False)) * 0.7
    assert all(f"temperature.{index}" in text for index in range(20))
    assert "next_page: 2" in text


def test_tools_are_nonexclusive_by_default() -> None:
    """验证工具声明默认非独占。"""
    assert SERVER_TOOL.is_exclusive is False


def test_one_exclusive_call_also_drops_invalid_calls() -> None:
    """验证存在独占调用时会同时丢弃无效工具调用。"""
    reply = AIMessage(
        content="",
        invalid_tool_calls=[{"name": "broken", "args": "{", "id": "bad"}],
        tool_calls=[tool_call("skills.load", {}, "load")],
    )

    cleaned = isolate_exclusive_call(reply, {"skills.load"})

    assert cleaned.invalid_tool_calls == []


async def _noop(name: str, arguments: dict[str, Any]) -> object:
    """返回固定成功响应的空操作工具执行器。

    Args: name, arguments。
    """
    del name, arguments
    return {"ok": True}


def _deps(
    responder: ScriptedResponder,
    run_tool: ServerToolRunner = _noop,
    max_steps: int = DEFAULT_MAX_STEPS,
    max_tool_result_chars: int = DEFAULT_MAX_TOOL_RESULT_CHARS,
) -> TurnDeps:
    """构造回合执行依赖配置。

    Args: responder, run_tool, max_steps, max_tool_result_chars。
    """
    return TurnDeps(
        model=responder,
        specs=(SERVER_TOOL, CLIENT_TOOL),
        run_tool=run_tool,
        max_steps=max_steps,
        max_tool_result_chars=max_tool_result_chars,
    )


async def test_a_plain_answer_finishes_in_one_step() -> None:
    """验证纯文本答复单步结束且无待执行客户端调用。"""
    responder = ScriptedResponder([AIMessage(content="就这些")])

    got = await run_turn(_deps(responder), [])

    assert got.reply == "就这些"
    assert got.pending == ()


async def test_a_server_tool_runs_here_and_the_model_sees_its_output() -> None:
    """验证服务端工具在本地执行且结果回传给模型。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content="",
                tool_calls=[tool_call("kb.search", {"q": "锅炉"}, "c1")],
            ),
            AIMessage(content="查到了"),
        ]
    )
    seen: list[tuple[str, dict[str, object]]] = []

    async def run_tool(name: str, arguments: dict[str, Any]) -> object:
        """记录调用参数并返回模拟命中数。

        Args: name, arguments。
        """
        seen.append((name, arguments))
        return {"hits": 1}

    got = await run_turn(_deps(responder, run_tool), [])

    assert seen == [("kb.search", {"q": "锅炉"})]
    assert got.reply == "查到了"


async def test_a_unique_single_underscore_alias_routes_to_the_client_tool() -> (
    None
):
    """验证唯一的下划线别名可路由到对应客户端工具。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content="",
                tool_calls=[
                    tool_call("user_ask", {"question": "选哪个"}, "c1")
                ],
            )
        ]
    )

    got = await run_turn(_deps(responder), [])

    assert [call.name for call in got.pending] == ["user.ask"]


async def test_an_exclusive_tool_is_the_only_call_kept_from_its_batch() -> None:
    """验证同一批调用中仅保留并执行独占工具。"""
    exclusive = ToolSpec(
        name="skills.load",
        description="取技能正文",
        parameters={"type": "object", "properties": {}},
        runs_on="server",
        is_exclusive=True,
    )
    responder = ScriptedResponder(
        [
            AIMessage(
                content="",
                invalid_tool_calls=[
                    {"name": "broken", "args": "{", "id": "invalid"}
                ],
                tool_calls=[
                    tool_call("kb.search", {"q": "先查"}, "regular"),
                    tool_call(
                        "skills.load",
                        {"name": "dashboard-binding"},
                        "exclusive-first",
                    ),
                    tool_call("user.ask", {"question": "哪个"}, "client"),
                ],
            ),
            AIMessage(content="读完指令后再决定"),
        ]
    )
    seen: list[tuple[str, dict[str, object]]] = []

    async def run_tool(name: str, arguments: dict[str, Any]) -> object:
        """记录调用参数并返回模拟技能指令。

        Args: name, arguments。
        """
        seen.append((name, arguments))
        return {"instructions": "完整指令"}

    deps = TurnDeps(
        model=responder,
        specs=(SERVER_TOOL, CLIENT_TOOL, exclusive),
        run_tool=run_tool,
    )
    got = await run_turn(deps, [])

    assert seen == [("skills.load", {"name": "dashboard-binding"})]
    assert got.pending == ()
    retained = responder.asked[1][0]
    assert isinstance(retained, AIMessage)
    assert [call["id"] for call in retained.tool_calls] == ["exclusive-first"]
    assert retained.invalid_tool_calls == []
    answer = responder.asked[1][-1]
    assert isinstance(answer, ToolMessage)
    assert answer.tool_call_id == "exclusive-first"


async def test_a_client_tool_stops_the_turn_instead_of_running_here() -> None:
    """验证客户端工具调用暂停回合而不由服务端执行。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content="",
                tool_calls=[
                    tool_call("user.ask", {"question": "哪一个"}, "c1")
                ],
            )
        ]
    )
    ran: list[str] = []

    async def run_tool(name: str, arguments: dict[str, Any]) -> object:
        """记录意外执行的服务端工具名。

        Args: name, arguments。
        """
        del arguments
        ran.append(name)
        return None

    got = await run_turn(_deps(responder, run_tool), [])

    assert ran == []
    assert [call.name for call in got.pending] == ["user.ask"]


async def test_a_failing_tool_never_takes_the_whole_turn_down() -> None:
    """验证单个工具异常会被记录为失败步骤而不中断整轮对话。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content="", tool_calls=[tool_call("kb.search", {}, "c1")]
            ),
            AIMessage(content="换个说法再试"),
        ]
    )

    async def boom(name: str, arguments: dict[str, Any]) -> object:
        """始终抛出运行时错误以模拟工具故障。

        Args: name, arguments。
        """
        del name, arguments
        raise RuntimeError("上游 503")

    got = await run_turn(_deps(responder, boom), [])

    assert got.reply == "换个说法再试"
    failed = [step for step in got.steps if step.state == "failed"]
    assert len(failed) == 1
    assert "上游 503" in (failed[0].error or "")


async def test_an_oversized_tool_result_is_clamped_and_says_so() -> None:
    """验证超长工具结果被截断并附带显式截断说明。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content="", tool_calls=[tool_call("kb.search", {}, "c1")]
            ),
            AIMessage(content="好"),
        ]
    )

    async def huge(name: str, arguments: dict[str, Any]) -> object:
        """返回超出预算的超长文本结果。

        Args: name, arguments。
        """
        del name, arguments
        return {"body": "长" * 5_000}

    await run_turn(_deps(responder, huge, max_tool_result_chars=200), [])

    fed = responder.asked[-1]
    body = str(fed[-1].content)
    assert len(body) < 1_000
    assert "已截断" in body


async def test_the_step_ceiling_is_configurable() -> None:
    """验证超过可配置步数上限时抛出步数超限错误。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content="", tool_calls=[tool_call("kb.search", {}, f"c{i}")]
            )
            for i in range(10)
        ]
    )

    with pytest.raises(TurnStepLimitReached):
        await run_turn(_deps(responder, max_steps=2), [])


async def test_a_reply_split_into_content_blocks_is_still_a_reply() -> None:
    """验证分块答复中仅提取文本块作为最终回复。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content=[
                    {
                        "type": "reasoning",
                        "summary": [
                            {"type": "summary_text", "text": "先查一下库"}
                        ],
                    },
                    {"type": "text", "text": "上限是 65 ℃。①"},
                ]
            )
        ]
    )

    got = await run_turn(_deps(responder), [])

    assert got.reply == "上限是 65 ℃。①"


async def test_a_block_that_is_not_text_never_reaches_the_reply() -> None:
    """验证非文本内容块不会混入最终回复正文。"""
    responder = ScriptedResponder(
        [
            AIMessage(
                content=[
                    {"type": "image_url", "image_url": {"url": "data:…"}},
                    {"type": "text", "text": "看图说话"},
                ]
            )
        ]
    )

    got = await run_turn(_deps(responder), [])

    assert got.reply == "看图说话"


async def test_a_tool_call_written_as_prose_is_actually_run() -> None:
    """验证模型在正文中书写的工具调用会被解析并执行。"""
    written = AIMessage(
        content=(
            "先看看原文。\n\n<tool_call>\n<function=kb.search>\n"
            "<parameter=query>冷却水</parameter>\n</function>\n</tool_call>"
        )
    )
    responder = ScriptedResponder([written, AIMessage(content="上限 65 ℃")])
    seen: list[dict[str, Any]] = []

    async def spy(name: str, arguments: dict[str, Any]) -> object:
        """记录被调用参数并返回空命中结果。

        Args: name, arguments。
        """
        del name
        seen.append(arguments)
        return {"hits": []}

    got = await run_turn(_deps(responder, spy), [])

    assert seen == [{"query": "冷却水"}]
    assert got.reply == "上限 65 ℃"


async def test_the_salvaged_block_never_reaches_the_stored_message() -> None:
    """验证从正文提取的工具调用标记不会保留在存储消息中。"""
    written = AIMessage(
        content=(
            "先看看原文。<tool_call><function=kb.search>"
            "<parameter=query>冷却水</parameter></function></tool_call>"
        )
    )
    responder = ScriptedResponder([written, AIMessage(content="好了")])

    got = await run_turn(_deps(responder), [])

    stored = "".join(str(one.content) for one in got.messages)
    assert "<tool_call>" not in stored
    assert "先看看原文。" in stored


async def test_a_real_tool_call_is_never_second_guessed() -> None:
    """验证存在原生工具调用时不会重复执行正文中的调用文本。"""
    both = AIMessage(
        content=(
            "我调了 <tool_call><function=kb.search>"
            "<parameter=query>复述</parameter></function></tool_call>"
        ),
        tool_calls=[tool_call("kb.search", {"query": "真的那次"}, "c1")],
    )
    responder = ScriptedResponder([both, AIMessage(content="好了")])
    seen: list[dict[str, Any]] = []

    async def spy(name: str, arguments: dict[str, Any]) -> object:
        """记录被调用参数并返回空字典。

        Args: name, arguments。
        """
        del name
        seen.append(arguments)
        return {}

    await run_turn(_deps(responder, spy), [])

    assert seen == [{"query": "真的那次"}]


async def test_the_second_tool_result_gets_only_the_room_that_is_left() -> None:
    """验证配置上下文预算后后续工具结果按剩余空间逐次收紧。"""
    calls = [
        AIMessage(content="", tool_calls=[tool_call("kb.search", {}, "c1")]),
        AIMessage(content="", tool_calls=[tool_call("kb.search", {}, "c2")]),
        AIMessage(content="够了"),
    ]
    responder = ScriptedResponder(calls)

    async def fat(name: str, arguments: dict[str, Any]) -> object:
        """返回较大的测试正文以消耗上下文预算。

        Args: name, arguments。
        """
        del name, arguments
        return {"body": "甲" * 3000}

    deps = replace(
        _deps(responder, fat),
        max_context_chars=4000,
        max_tool_result_chars=3000,
    )
    got = await run_turn(deps, [])

    sizes = [
        len(str(one.content))
        for one in got.messages
        if isinstance(one, ToolMessage)
    ]
    assert sizes[0] > sizes[1], sizes
    assert sizes[1] >= MIN_TOOL_RESULT_CHARS


async def test_without_a_context_budget_nothing_shrinks() -> None:
    """验证未配置上下文预算时不会额外收紧后续工具结果。"""
    calls = [
        AIMessage(content="", tool_calls=[tool_call("kb.search", {}, "c1")]),
        AIMessage(content="", tool_calls=[tool_call("kb.search", {}, "c2")]),
        AIMessage(content="够了"),
    ]

    async def fat(name: str, arguments: dict[str, Any]) -> object:
        """返回较大的测试正文以比较多次结果长度。

        Args: name, arguments。
        """
        del name, arguments
        return {"body": "甲" * 3000}

    got = await run_turn(_deps(ScriptedResponder(calls), fat), [])

    sizes = [
        len(str(one.content))
        for one in got.messages
        if isinstance(one, ToolMessage)
    ]
    assert sizes[0] == sizes[1]


async def test_a_turn_that_says_nothing_is_reported_not_swallowed(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证回合正常结束但回复为空时会记录告警事件。

    Args: caplog。
    """
    responder = ScriptedResponder([AIMessage(content="")])

    with caplog.at_level("WARNING"):
        got = await run_turn(_deps(responder), [])

    assert got.reply == ""
    events = [
        getattr(one, "payload", {}).get("event") for one in caplog.records
    ]
    assert "turn_said_nothing" in events


async def test_the_tools_stop_being_offered_once_the_room_is_gone() -> None:
    """验证上下文预算耗尽后后续请求不再下发工具声明。"""
    calls = [
        AIMessage(content="", tool_calls=[tool_call("kb.search", {}, "c1")]),
        AIMessage(content="就这些"),
    ]
    responder = ScriptedResponder(calls)

    async def fat(name: str, arguments: dict[str, Any]) -> object:
        """返回较大的测试正文以耗尽剩余预算。

        Args: name, arguments。
        """
        del name, arguments
        return {"body": "甲" * 3000}

    deps = replace(
        _deps(responder, fat),
        max_context_chars=1500,
        max_tool_result_chars=3000,
    )
    await run_turn(deps, [])

    assert responder.tools_seen == [2, 0]


async def test_a_written_call_is_not_salvaged_once_the_room_is_gone() -> None:
    """验证预算耗尽后不再提取或执行正文中的工具调用文本。"""
    written = AIMessage(
        content=(
            "还得再查。<tool_call><function=kb.search>"
            "<parameter=query>再查一遍</parameter></function></tool_call>"
        )
    )
    responder = ScriptedResponder([written])
    deps = replace(_deps(responder), max_context_chars=1)

    got = await run_turn(deps, [])

    assert not [one for one in got.steps if one.kind == "server_tool"]
    assert "<tool_call>" in got.reply


async def test_salvaged_client_calls_across_turns_have_distinct_ids() -> None:
    """验证跨回合提取的客户端工具调用具备唯一调用标识。"""
    written = AIMessage(
        content=(
            "<tool_call><function=user.ask><parameter=question>继续吗？</parameter>"
            "</function></tool_call>"
        )
    )
    responder = ScriptedResponder(
        [written, written, AIMessage(content="已完成")]
    )
    deps = _deps(responder)
    first = await run_turn(deps, [])
    first_id = first.pending[0].call_id
    first_result = ToolMessage(
        content='{"picked":["yes"]}', tool_call_id=first_id
    )
    second = await run_turn(deps, [*first.messages, first_result])
    second_id = second.pending[0].call_id
    assert first_id != second_id
    second_result = ToolMessage(
        content='{"picked":["no"]}', tool_call_id=second_id
    )
    last = await run_turn(
        deps, [*first.messages, first_result, *second.messages, second_result]
    )
    assert last.reply == "已完成"
    assert last.pending == ()
    actual_results = [
        message
        for message in responder.asked[-1]
        if isinstance(message, ToolMessage)
    ]
    assert [
        (message.tool_call_id, message.content) for message in actual_results
    ] == [
        (first_id, '{"picked":["yes"]}'),
        (second_id, '{"picked":["no"]}'),
    ]


async def test_salvages_tool_call_emitted_in_reasoning_when_content_empty() -> (
    None
):
    """验证正文为空且工具调用落入思考通道时能正确捡回并执行。"""
    leaked = AIMessage(
        content="",
        additional_kwargs={
            "reasoning_content": (
                '<tool_call>\n{"name": "kb.search", '
                '"arguments": {"query": "过载报警"}}\n</tool_call>'
            )
        },
    )
    responder = ScriptedResponder([leaked, AIMessage(content="已查到方案")])
    seen: list[dict[str, Any]] = []

    async def spy(name: str, arguments: dict[str, Any]) -> object:
        """记录被调用参数并返回模拟片段。Args: name, arguments。"""
        del name
        seen.append(arguments)
        return {"hits": ["过载排查"]}

    got = await run_turn(_deps(responder, run_tool=spy), [])

    assert seen == [{"query": "过载报警"}]
    assert got.reply == "已查到方案"
    stored_ai = next(one for one in got.messages if isinstance(one, AIMessage))
    assert stored_ai.content == ""
    assert "<tool_call>" not in str(
        stored_ai.additional_kwargs.get("reasoning_content", "")
    )


async def test_does_not_salvage_reasoning_tool_call_when_answer_present() -> (
    None
):
    """验证正文已有答复时不会误执行思考通道中提到的工具调用。"""
    answered = AIMessage(
        content="无需再次检索，已有结论。",
        additional_kwargs={
            "reasoning_content": (
                '<tool_call>\n{"name": "kb.search", '
                '"arguments": {"query": "草稿"}}\n</tool_call>'
            )
        },
    )
    responder = ScriptedResponder([answered])
    seen: list[dict[str, Any]] = []

    async def spy(name: str, arguments: dict[str, Any]) -> object:
        """记录被调用参数。Args: name, arguments。"""
        del name
        seen.append(arguments)
        return {}

    got = await run_turn(_deps(responder, run_tool=spy), [])

    assert seen == []
    assert got.reply == "无需再次检索，已有结论。"


async def test_run_turn_raises_when_stream_yields_no_outcome(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证事件流未产出终态结果时回合辅助函数抛出运行期错误。

    Args: monkeypatch。
    """

    async def empty_stream(*_args: Any, **_kwargs: Any) -> Any:
        """产出空事件流以触发终态缺失检查。"""
        if False:
            yield None

    monkeypatch.setattr(llm_testing, "stream_turn", empty_stream)
    with pytest.raises(RuntimeError, match="未产出最终结果"):
        await run_turn(_deps(ScriptedResponder([])), [])

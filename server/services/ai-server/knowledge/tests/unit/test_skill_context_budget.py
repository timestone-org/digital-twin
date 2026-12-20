"""小窗口完整调用链：技能加载、资源分页与客户端续推均保持可用。"""

import json
from dataclasses import dataclass, field, replace
from typing import Any

import pytest
from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)

from knowledge_server.apps.chat.errors import ChatContextTooLarge
from knowledge_server.apps.chat.services import advance_service as svc
from knowledge_server.apps.chat.services import budget
from knowledge_server.apps.chat.services.context import (
    ContextProjection,
    marked,
)
from knowledge_server.apps.chat.services.scope import ALL_BASES
from knowledge_server.apps.chat.services.tools.client import ASK_SPEC
from knowledge_server.apps.chat.services.tools.collect import COLLECT_SPECS
from knowledge_server.apps.chat.services.tools.guides import describe_tool
from knowledge_server.apps.chat.services.tools.knowledge import KNOWLEDGE_SPECS
from knowledge_server.apps.chat.skills import default_catalog
from llmcore.memory import HistoryRow, history
from llmcore.testing import asks
from llmcore.tools.execution import ToolExecutor
from llmcore.tools.shapes import openai_schema
from llmcore.turn import TurnDeps, run_turn
from llmcore.turn.loop import ServerToolRunner

# 测试用客户端工具名列表
CLIENTS = ("user.ask", "collect.search_points", "collect.watch_point")


@dataclass
class Model:
    """按预置列表依次回复的模型替身。"""

    replies: list[AIMessage]
    seen: list[dict[str, Any]] = field(default_factory=list)

    async def respond(self, **kwargs: Any) -> AIMessage:
        """记录请求参数并返回下一条预置回复。Args: kwargs。"""
        self.seen.append(kwargs)
        return self.replies.pop(0)


async def _unused(_name: str, _arguments: dict[str, Any]) -> object:
    """拒绝服务端执行业务工具的占位回调。Args: _name, _arguments。"""
    raise AssertionError("Only metadata may execute on the server")


def _rows(messages: list[BaseMessage]) -> list[HistoryRow]:
    """将消息列表转换为历史记录行。Args: messages。"""
    return [
        HistoryRow(role=role, content_json=content, seq=index)
        for index, message in enumerate(messages)
        for role, content in [history.to_content(message)]
    ]


async def _run(
    model: Model,
    payload: svc.AdvanceInput,
    rows: list[HistoryRow],
    runner: ServerToolRunner = _unused,
):
    """在受限上下文预算下执行单轮对话。Args: model, payload, rows, runner。"""
    skills = default_catalog().select()
    specs = svc._turn_specs(
        (*KNOWLEDGE_SPECS, ASK_SPEC, *COLLECT_SPECS), CLIENTS
    )
    messages = svc.assemble(
        payload=payload, rows=rows, summary=None, scope=ALL_BASES
    )
    deps = TurnDeps(
        model=model,
        specs=specs,
        run_tool=ToolExecutor(
            specs,
            skills,
            runner,
            describe=describe_tool,
            max_skill_chars=budget.result_chars(6656, 20000),
            result_reserve_chars=400,
        ),
        max_context_chars=budget.context_chars(6656),
        max_tool_result_chars=budget.result_chars(6656, 20000),
        prepare_messages=ContextProjection(
            budget.context_chars(6656),
            len(
                json.dumps(
                    [openai_schema(one) for one in specs], ensure_ascii=False
                )
            ),
            skills,
            history.replay(rows),
            878,
        ),
    )
    result = await run_turn(deps, messages)
    for call in model.seen:
        assert len(call["tools"]) == 9
        size = len(json.dumps(call["tools"], ensure_ascii=False)) + sum(
            history.sized(one) for one in call["messages"]
        )
        assert size + 400 < budget.context_chars(6656)
    return messages, result


async def test_skill_load_resource_read_keeps_tools_and_truthful_paging() -> (
    None
):
    """验证加载技能与读取资源保留工具集且不发生误截断。"""
    model = Model(
        [
            asks("skills.load", "load", name="knowledge-live-data"),
            asks(
                "skills.read_resource",
                "resource",
                name="knowledge-live-data",
                path="references/live-data.md",
            ),
            AIMessage(content="已读本页"),
        ]
    )
    _, result = await _run(
        model,
        svc.AdvanceInput(
            user_text="查余热回收水箱当前温度",
            client_tools=CLIENTS,
        ),
        [],
    )
    receipts = [
        message
        for message in result.messages
        if isinstance(message, ToolMessage)
    ]
    assert len(receipts) == 2
    assert all("已截断" not in str(message.content) for message in receipts)
    assert all(step.state != "failed" for step in result.steps)


def _point_items() -> list[dict[str, str]]:
    """构造示例点位候选列表。"""
    return [
        {
            "node_key": (
                "10000000-0000-4000-8000-000000000001:" f"DM.DM.DB100.REAL10{n}"
            ),
            "name": f"water tank {n} temperature (example production workshop)",
            "source_name": "Demo area",
            "code": f"temperature-{n}",
        }
        for n in range(4)
    ]


def _search_receipt(items: list[dict[str, str]]) -> dict[str, Any]:
    """将点位候选封装为搜索回执。Args: items。"""
    return {
        "items": [
            {**one, "source_id": one["node_key"].partition(":")[0]}
            for one in items
        ],
        "mode": "hybrid",
        "pending_count": 0,
    }


async def _searched_history(
    question: str = "show the water tank temperature",
) -> list[HistoryRow]:
    """生成已完成技能加载与点位搜索的历史记录。Args: question。"""
    model = Model(
        [
            asks("skills.load", "load", name="knowledge-live-data"),
            asks(
                "collect.search_points",
                "search",
                query="water tank temperature",
            ),
        ]
    )
    seed, result = await _run(
        model,
        svc.AdvanceInput(user_text=question, client_tools=CLIENTS),
        [],
    )
    return _rows([*seed[2:], *result.messages])


def _assert_paired(model: Model) -> None:
    """断言每次调用的工具回执均匹配前置调用。Args: model。"""
    for call in model.seen:
        ids = {
            str(tool["id"])
            for msg in call["messages"]
            if isinstance(msg, AIMessage)
            for tool in msg.tool_calls
        }
        assert all(
            msg.tool_call_id in ids
            for msg in call["messages"]
            if isinstance(msg, ToolMessage)
        )


def _watch_model(keys: list[str]) -> Model:
    """构造批量订阅指定点位的模型替身。Args: keys。"""
    return Model(
        [
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "name": "collect.watch_point",
                        "id": f"watch-{n}",
                        "args": {"node_key": key},
                    }
                    for n, key in enumerate(keys)
                ],
            )
        ]
    )


async def test_small_window_completes_live_data_workflow() -> None:
    """验证小窗口下可完成实时数据选择与订阅流程。"""
    rows = await _searched_history()
    items = _point_items()
    choose = Model(
        [
            asks(
                "user.ask",
                "choose",
                question="Which tanks?",
                allow_multiple=True,
                options=[
                    {"value": one["node_key"], "label": one["name"]}
                    for one in items
                ],
            )
        ]
    )
    incoming = svc.AdvanceInput(
        tool_results=[
            svc.ClientToolResult(call_id="search", output={"items": items})
        ],
        client_tools=CLIENTS,
    )
    _, asked = await _run(choose, incoming, rows)
    assert asked.pending[0].name == "user.ask"
    rows = _rows(
        [
            *history.replay(rows),
            *svc.incoming_messages(incoming),
            *asked.messages,
        ]
    )
    keys = [items[n]["node_key"] for n in (0, 2)]
    watched = _watch_model(keys)
    payload = svc.AdvanceInput(
        tool_results=[
            svc.ClientToolResult(
                call_id="choose", output={"picked": keys, "is_cancelled": False}
            )
        ],
        client_tools=CLIENTS,
    )
    _, outcome = await _run(watched, payload, rows)
    assert [one.name for one in outcome.pending] == ["collect.watch_point"] * 2
    _assert_paired(choose)
    _assert_paired(watched)


def test_projection_recomputes_skill_restoration_after_history_drops() -> None:
    """验证历史裁剪后投影会恢复已加载技能指令。"""
    skill = replace(default_catalog().skills[0], body="约束" * 400)
    load = asks("skills.load", "load", name=skill.name)
    receipt = ToolMessage(
        content=json.dumps({"ok": True, "instructions": skill.body}),
        tool_call_id="load",
    )
    question = HumanMessage(content="当前问题")
    messages = [
        *marked([SystemMessage(content="规则")], "prefix"),
        load,
        receipt,
        AIMessage(content="旧答复" * 1200),
        question,
    ]
    projection = ContextProjection(8000, 4343, (skill,), [], 1000)
    result = projection(messages)
    assert sum(history.sized(one) for one in result) + 4343 + 400 < 8000
    assert question in result
    assert any(
        "已加载技能恢复" in str(one.content) and skill.body in str(one.content)
        for one in result
    )
    assert len(messages) == 5


async def test_continuation_keeps_skill_and_receipt_with_long_question() -> (
    None
):
    """验证长问题续推时仍保留技能说明与搜索回执。"""
    question = "请查询水箱当前温度，确认编码后只打开一张只读实时卡片。" * 9
    rows = await _searched_history(question)
    items = _point_items()
    model = _watch_model([items[0]["node_key"]])

    _, outcome = await _run(
        model,
        svc.AdvanceInput(
            tool_results=[
                svc.ClientToolResult("search", _search_receipt(items))
            ],
            client_tools=CLIENTS,
        ),
        rows,
    )

    seen = model.seen[0]["messages"]
    assert any(one.content == question for one in seen)
    assert any("回执只代表卡片创建" in str(one.content) for one in seen)
    assert any(items[0]["node_key"] in str(one.content) for one in seen)
    assert outcome.pending[0].name == "collect.watch_point"
    _assert_paired(model)


async def test_card_completion_keeps_search_evidence_until_answer() -> None:
    """验证卡片打开回执后直至回复前仍保留检索证据。"""
    question = "请查询水箱当前温度，确认编码后只打开一张只读实时卡片。" * 9
    rows = await _searched_history(question)
    items = _point_items()
    searched = svc.AdvanceInput(
        tool_results=[svc.ClientToolResult("search", _search_receipt(items))],
        client_tools=CLIENTS,
    )
    _, watched = await _run(
        _watch_model([items[0]["node_key"]]), searched, rows
    )
    rows = _rows(
        [
            *history.replay(rows),
            *svc.incoming_messages(searched),
            *watched.messages,
        ]
    )
    model = Model([AIMessage(content="卡片已打开")])
    await _run(
        model,
        svc.AdvanceInput(
            tool_results=[
                svc.ClientToolResult(
                    "watch-0", {"kind": "collect.live.v1", **items[0]}
                )
            ],
            client_tools=CLIENTS,
        ),
        rows,
    )
    names = {
        call["name"]
        for one in model.seen[0]["messages"]
        if isinstance(one, AIMessage)
        for call in one.tool_calls
    }
    assert {"collect.search_points", "collect.watch_point"} <= names
    _assert_paired(model)


async def test_business_results_leave_room_for_loaded_skill_and_tools() -> None:
    """验证业务结果裁剪为已加载技能和工具调用留出预算。"""

    async def search(_name: str, _arguments: dict[str, Any]) -> object:
        """返回超长文档证据模拟检索结果。Args: _name, _arguments。"""
        return {"document_title": "能耗报告", "text": "资料证据\n" * 3000}

    model = Model(
        [
            asks("skills.load", "load", name="knowledge-retrieval"),
            asks(
                "kb.read_chunk",
                "search",
                chunk_id="01a06b37-bcdb-73ec-bb62-5cd467b641a9",
            ),
            AIMessage(content="已有足够依据"),
        ]
    )
    await _run(
        model,
        svc.AdvanceInput(user_text="查二月能耗", client_tools=CLIENTS),
        [],
        search,
    )
    seen = model.seen[-1]["messages"]
    assert any("每句资料结论" in str(one.content) for one in seen)
    assert any("资料证据" in str(one.content) for one in seen)
    assert not any(
        "必须调用 skills.load 重新加载" in str(one.content) for one in seen
    )


def test_projection_preserves_a_multi_tool_batch_and_current_question() -> None:
    """验证投影保留完整的多工具调用批次与当前问题。"""
    calls = AIMessage(
        content="",
        tool_calls=[
            {"id": str(n), "name": "kb.search", "args": {}} for n in range(2)
        ],
    )
    replies = [
        ToolMessage(content=f"回执{n}", tool_call_id=str(n)) for n in range(2)
    ]
    question = HumanMessage(content="用户原问题")
    messages = [
        *marked([SystemMessage(content="规则")], "prefix"),
        question,
        AIMessage(content="旧记录" * 1000),
        calls,
        *replies,
    ]
    projection = ContextProjection(1600, 200, (), [])
    result = projection(messages)
    assert question in result
    assert calls in result
    assert all(reply in result for reply in replies)
    assert len(messages) == 6


def test_unknown_budget_keeps_existing_messages() -> None:
    """验证预算未知时原样保留现有消息。"""
    messages = [HumanMessage(content="保留原窗口")]
    assert ContextProjection(0, 0, (), [])(messages) == messages


def test_tool_window_keeps_the_original_user_request() -> None:
    """验证多轮工具交互后仍保留原始用户请求。"""
    request = "只查二月报告，重点看异常能耗，实时点位保持只读。"
    messages: list[BaseMessage] = [HumanMessage(content=request)]
    for index in range(22):
        call_id = f"search-{index}"
        messages.extend(
            [
                asks("kb.list_bases", call_id),
                ToolMessage(content="当前可查一个库", tool_call_id=call_id),
            ]
        )
    assembled = svc.assemble(
        payload=svc.AdvanceInput(tool_results=[]),
        rows=_rows(messages),
        summary=None,
        scope=ALL_BASES,
    )
    assert sum(one.content == request for one in assembled) == 1


def test_oversized_current_request_has_an_actionable_failure() -> None:
    """验证当前请求超出预算时抛出可操作提示错误。"""
    with pytest.raises(ChatContextTooLarge, match="缩小查询范围"):
        ContextProjection(900, 500, (), [])([HumanMessage(content="问" * 1000)])


@pytest.mark.parametrize("limit", [7027, 0])
def test_interrupted_old_call_keeps_its_late_filler_with_the_call(
    limit: int,
) -> None:
    """验证中断调用的补齐消息与原调用保持成对。Args: limit。"""
    cancelled = asks("user.ask", "cancelled", question="旧选择", options=[])
    cancelled.content = "旧说明" * 200
    filler = history.fillers(("cancelled",))[0]
    messages = [
        *marked([SystemMessage(content="规" * 1200)], "prefix"),
        cancelled,
        HumanMessage(content="另一问题"),
        AIMessage(content="答复" * 400),
        filler,
        HumanMessage(content="现在的问题"),
    ]
    result = ContextProjection(limit, 4343, (), [])(messages)
    calls = {
        call["id"]
        for one in result
        if isinstance(one, AIMessage)
        for call in one.tool_calls
    }
    assert all(
        one.tool_call_id in calls
        for one in result
        if isinstance(one, ToolMessage)
    )
    if cancelled in result:
        assert result[result.index(cancelled) + 1] is filler

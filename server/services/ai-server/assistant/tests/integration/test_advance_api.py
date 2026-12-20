"""验证会话推进接口的流式事件输出、工具调用往返、快照与落库契约。"""

import json
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

import pytest
from langchain_core.messages import AIMessage, BaseMessage, ToolMessage
from sqlalchemy import update

from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.apps.chat.models import ChatSession
from ai_assistant.apps.chat.services.perception import vision
from ai_assistant.llm.ports import ModelKind
from integration.advance_support import (
    SESSIONS_URL,
)
from integration.advance_support import (
    advance as _advance,
)
from integration.advance_support import (
    asks as _asks,
)
from integration.advance_support import (
    install as _install,
)
from integration.advance_support import (
    new_session as _new_session,
)
from integration.conftest import DbStack
from llmcore.testing import ScriptedChat, StreamingChat

pytestmark = pytest.mark.requires_postgres

PNG = "data:image/png;base64,iVBORw0KGgo="  # 测试用 PNG 数据 URL


async def test_late_partial_receipt_replays_adjacent_preserving_database_order(
    db_stack: DbStack,
) -> None:
    """验证晚到部分回执重放时保持邻接且不改库内顺序。Args: db_stack。"""
    first = AIMessage(
        content="",
        tool_calls=[
            {"id": "a", "name": "dashboard.write_binding", "args": {}},
            {"id": "b", "name": "dashboard.write_binding", "args": {}},
        ],
    )
    model = ScriptedChat(
        script=[
            first,
            AIMessage(content="新回复"),
            AIMessage(content="继续回复"),
        ]
    )
    _install(db_stack, model)
    session_id = await _new_session(db_stack.client)
    await _advance(db_stack.client, session_id, user_text="旧要求")
    await _advance(db_stack.client, session_id, user_text="新要求")
    response = await db_stack.client.post(
        f"{SESSIONS_URL}/{session_id}:receipts",
        json={"tool_results": [{"call_id": "a", "output": "实际草稿结果"}]},
    )
    assert response.status_code == 200
    await _advance(db_stack.client, session_id, user_text="继续")
    _assert_adjacent_partial_replies(model.seen[-1])
    detail = await db_stack.client.get(f"{SESSIONS_URL}/{session_id}")
    messages = detail.json()["data"]["messages"]
    assert [message["role"] for message in messages] == [
        "user",
        "assistant",
        "user",
        "assistant",
        "tool",
        "user",
        "assistant",
    ]
    steps = [
        step
        for message in messages
        for step in message["steps"]
        if step["kind"] == "client_tool"
    ]
    assert [step["state"] for step in steps] == ["succeeded", "awaiting_client"]
    assert "执行状态未知" not in json.dumps(messages, ensure_ascii=False)


def _assert_adjacent_partial_replies(seen: Sequence[BaseMessage]) -> None:
    """断言实际回执与未知占位邻接且不重复。Args: seen。"""
    call_at = next(
        index
        for index, message in enumerate(seen)
        if isinstance(message, AIMessage) and message.tool_calls
    )
    answers = seen[call_at + 1 : call_at + 3]
    assert all(isinstance(message, ToolMessage) for message in answers)
    assert [message.content for message in answers] == [
        "实际草稿结果",
        "这一步尚无实际回执，执行状态未知；不要自动重试。",
    ]
    assert (
        sum(
            isinstance(message, ToolMessage) and message.tool_call_id == "a"
            for message in seen
        )
        == 1
    )


async def test_a_plain_answer_streams_a_step_then_done(
    db_stack: DbStack,
) -> None:
    """验证普通问答先流式输出增量与步骤再结束回合。Args: db_stack。"""
    _install(db_stack, ScriptedChat(reply=AIMessage(content="你好")))
    session_id = await _new_session(db_stack.client)

    events = await _advance(db_stack.client, session_id, user_text="在吗")

    assert [name for name, _ in events if name != "context"] == [
        "message.delta",
        "step",
        "turn.done",
    ]
    delta = next(body for name, body in events if name == "message.delta")
    assert delta == {"channel": "text", "text": "你好"}
    assert events[0][1]["max_tokens"] == 32768
    assert events[0][1]["state"] == "ready"
    assert events[-1][1]["reply"] == "你好"


async def test_the_snapshot_of_the_page_reaches_the_model(
    db_stack: DbStack,
) -> None:
    """验证页面快照被注入末条消息而非系统提示词。Args: db_stack。"""
    model = ScriptedChat(reply=AIMessage(content="好"))
    _install(db_stack, model)
    session_id = await _new_session(db_stack.client)

    await _advance(
        db_stack.client,
        session_id,
        user_text="把这个模块的标题改成机组温度",
        surface_context={
            "selected_id": "n7",
            "selected": {"id": "n7", "module_type": "info-card"},
        },
    )

    seen = model.seen[0]
    state = str(seen[-1].content)
    assert "n7" in state
    assert "info-card" in state
    assert "n7" not in str(seen[0].content)


async def test_an_oversized_snapshot_is_refused_up_front(
    db_stack: DbStack,
) -> None:
    """验证超大页面快照在进入推进前被拒绝。Args: db_stack。"""
    _install(db_stack, ScriptedChat(reply=AIMessage(content="好")))
    session_id = await _new_session(db_stack.client)

    response = await db_stack.client.post(
        f"{SESSIONS_URL}/{session_id}:advance",
        json={
            "surface_kind": "dashboard-editor",
            "user_text": "看看",
            "surface_context": {"nodes": ["n" * 200 for _ in range(400)]},
        },
    )

    assert response.status_code == 400


async def test_the_thinking_is_streamed_but_never_stored(
    db_stack: DbStack,
) -> None:
    """验证推理过程仅流式输出且不落库。Args: db_stack。"""
    _install(
        db_stack,
        StreamingChat(parts=[("绑好了", "先查点位，再逐个写进去")]),
    )
    session_id = await _new_session(db_stack.client)

    events = await _advance(db_stack.client, session_id, user_text="帮我绑点")

    thoughts = [
        body["text"]
        for name, body in events
        if name == "message.delta" and body["channel"] == "reasoning"
    ]
    assert thoughts == ["先查点位，再逐个写进去"]

    detail = await db_stack.client.get(f"{SESSIONS_URL}/{session_id}")
    stored = json.dumps(detail.json()["data"]["messages"], ensure_ascii=False)
    assert "先查点位" not in stored
    assert "绑好了" in stored


async def test_the_turn_is_persisted_with_its_steps(
    db_stack: DbStack,
) -> None:
    """验证推进后的用户与助手消息及步骤均已落库。Args: db_stack。"""
    _install(db_stack, ScriptedChat(reply=AIMessage(content="你好")))
    session_id = await _new_session(db_stack.client)
    await _advance(db_stack.client, session_id, user_text="在吗")

    detail = await db_stack.client.get(f"{SESSIONS_URL}/{session_id}")
    messages = detail.json()["data"]["messages"]
    assert [m["role"] for m in messages] == ["user", "assistant"]
    assert len(messages[-1]["steps"]) == 1


async def test_a_client_tool_stops_the_stream_and_is_recorded(
    db_stack: DbStack,
) -> None:
    """验证客户端工具中断事件流并记录待回传步骤。Args: db_stack。"""
    _install(
        db_stack,
        ScriptedChat(
            script=[
                _asks("skills.load", "s1", name="dashboard-binding"),
                _asks(
                    "dashboard.write_binding",
                    "w1",
                    node_id="n1",
                    field_key="itemValues[0].value",
                    node_key="src:K1_TT02_PI",
                ),
            ]
        ),
    )
    session_id = await _new_session(db_stack.client)

    events = await _advance(db_stack.client, session_id, user_text="帮我绑点")

    names = [name for name, _ in events]
    assert names[-1] == "client_tool.request"
    assert "step" in names
    calls = events[-1][1]["calls"]
    assert calls[0]["name"] == "dashboard.write_binding"
    assert calls[0]["call_id"] == "w1"

    detail = await db_stack.client.get(f"{SESSIONS_URL}/{session_id}")
    steps = detail.json()["data"]["messages"][-1]["steps"]
    waiting = [s for s in steps if s["state"] == "awaiting_client"]
    assert len(waiting) == 1


async def test_the_browser_can_hand_the_result_back(
    db_stack: DbStack,
) -> None:
    """验证回传客户端工具结果后可继续完成回合。Args: db_stack。"""
    _install(
        db_stack,
        ScriptedChat(
            script=[
                _asks("dashboard.write_binding", "w1", node_id="n1"),
                AIMessage(content="绑好了，保存之后才会有数值"),
            ]
        ),
    )
    session_id = await _new_session(db_stack.client)
    await _advance(db_stack.client, session_id, user_text="帮我绑点")

    events = await _advance(
        db_stack.client,
        session_id,
        tool_results=[{"call_id": "w1", "output": {"ok": True}}],
    )

    assert events[-1][0] == "turn.done"
    assert "保存之后" in events[-1][1]["reply"]


async def test_sending_both_a_message_and_results_is_refused(
    db_stack: DbStack,
) -> None:
    """验证同时提交文本消息与工具结果时被拒绝。Args: db_stack。"""
    _install(db_stack, ScriptedChat())
    session_id = await _new_session(db_stack.client)

    response = await db_stack.client.post(
        f"{SESSIONS_URL}/{session_id}:advance",
        json={
            "surface_kind": "dashboard-editor",
            "user_text": "在吗",
            "tool_results": [{"call_id": "w1", "output": 1}],
        },
    )
    assert response.status_code == 400
    assert response.json()["code"] == 40001


async def test_another_plain_callers_session_cannot_be_advanced(
    db_stack: DbStack, sign: Any
) -> None:
    """验证普通用户无法推进他人会话。Args: db_stack, sign。"""
    _install(db_stack, ScriptedChat())
    session_id = await _new_session(db_stack.client)

    response = await db_stack.client.post(
        f"{SESSIONS_URL}/{session_id}:advance",
        json={"surface_kind": "dashboard-editor", "user_text": "在吗"},
        headers=sign([ASSISTANT_USE]),
    )
    assert response.status_code == 404


async def test_an_unknown_session_is_missing(db_stack: DbStack) -> None:
    """验证推进不存在的会话返回 404。Args: db_stack。"""
    _install(db_stack, ScriptedChat())
    response = await db_stack.client.post(
        f"{SESSIONS_URL}/{uuid.uuid4()}:advance",
        json={"surface_kind": "dashboard-editor", "user_text": "在吗"},
    )
    assert response.status_code == 404


async def test_a_screenshot_goes_to_the_vision_model_and_stays_out_of_the_db(
    db_stack: DbStack,
) -> None:
    """验证截图路由至视觉模型且原始数据不落库。Args: db_stack。"""
    asked: list[ModelKind] = []
    _install(
        db_stack,
        ScriptedChat(
            script=[
                _asks("dashboard.capture", "p1"),
                AIMessage(content="左上角那个卡片比右边三个矮 12 像素"),
            ]
        ),
        asked,
    )
    session_id = await _new_session(db_stack.client)
    await _advance(db_stack.client, session_id, user_text="看看我这屏怎么样")

    events = await _advance(
        db_stack.client,
        session_id,
        tool_results=[{"call_id": "p1", "output": PNG}],
    )

    assert events[-1][0] == "turn.done"
    assert asked[-1] == "vision"

    detail = await db_stack.client.get(f"{SESSIONS_URL}/{session_id}")
    stored = json.dumps(detail.json()["data"], ensure_ascii=False)
    assert PNG not in stored
    assert vision.PLACEHOLDER in stored


async def test_writing_a_plan_streams_a_snapshot_and_persists_it(
    db_stack: DbStack,
) -> None:
    """验证写入计划会流式推送计划快照并持久化。Args: db_stack。"""
    model = ScriptedChat(
        script=[
            _asks(
                "plan.write",
                "c-plan",
                title="绑完整屏",
                items=[
                    {"title": "读画布", "status": "in_progress"},
                    {"title": "绑温度槽"},
                ],
            )
        ],
        reply=AIMessage(content="计划立好了"),
    )
    _install(db_stack, model)
    session_id = await _new_session(db_stack.client)

    events = await _advance(db_stack.client, session_id, user_text="把整屏绑好")

    names = [name for name, _ in events]
    step_at = names.index("step", names.index("step") + 1)
    assert names[step_at + 1] == "plan"
    plan = next(data for name, data in events if name == "plan")["plan"]
    assert plan["state"] == "active"
    assert [one["status"] for one in plan["items"]] == [
        "in_progress",
        "pending",
    ]

    detail = await db_stack.client.get(f"{SESSIONS_URL}/{session_id}")
    assert detail.status_code == 200
    stored = detail.json()["data"]["plan_json"]
    assert stored is not None
    assert stored["title"] == "绑完整屏"
    last_input = model.seen[-1]
    assert "你正在做第 1 项" in str(last_input[-1].content)
    assert "读画布" in str(last_input[-1].content)
    assert (
        sum("## 当前计划" in str(message.content) for message in last_input)
        == 1
    )


async def test_the_plan_reaches_the_next_rounds_prompt(
    db_stack: DbStack,
) -> None:
    """验证已持久化计划会注入下一轮末条提示状态块。Args: db_stack。"""
    first = ScriptedChat(
        script=[
            _asks(
                "plan.write",
                "c-plan",
                items=[{"title": "绑温度槽", "status": "in_progress"}],
            )
        ],
        reply=AIMessage(content="开工"),
    )
    _install(db_stack, first)
    session_id = await _new_session(db_stack.client)
    await _advance(db_stack.client, session_id, user_text="绑一下")

    second = ScriptedChat(reply=AIMessage(content="继续"))
    _install(db_stack, second)
    await _advance(db_stack.client, session_id, user_text="继续吧")

    seen = second.seen[0]
    state = str(seen[-1].content)
    assert "## 当前计划" in state
    assert "你正在做第 1 项：**绑温度槽**" in state
    assert "## 当前计划" not in str(seen[0].content)


async def test_a_new_turn_moves_the_session_to_the_top(
    db_stack: DbStack,
) -> None:
    """验证新回合会刷新会话更新时间且不递增版本号。Args: db_stack。"""
    _install(db_stack, ScriptedChat(reply=AIMessage(content="好")))
    session_id = await _new_session(db_stack.client)
    long_ago = datetime(2020, 1, 1, tzinfo=UTC)
    async with db_stack.sessions() as session:
        await session.execute(
            update(ChatSession)
            .where(ChatSession.id == uuid.UUID(session_id))
            .values(updated_at=long_ago)
        )
        await session.commit()
    before = await db_stack.client.get(f"{SESSIONS_URL}/{session_id}")

    await _advance(db_stack.client, session_id, user_text="在吗")

    after = (await db_stack.client.get(f"{SESSIONS_URL}/{session_id}")).json()
    assert datetime.fromisoformat(after["data"]["updated_at"]) > long_ago
    assert after["data"]["row_version"] == before.json()["data"]["row_version"]


async def test_context_refusal_keeps_already_completed_tool_receipts(
    db_stack: DbStack,
) -> None:
    """验证上下文超限拒绝时保留已完成工具回执。Args: db_stack。"""
    model = ScriptedChat(
        script=[
            _asks(
                "plan.write",
                "saved-plan",
                title="保留执行记录",
                items=[{"title": "已经执行", "status": "in_progress"}],
            ),
            _asks("tools.describe", "oversized-call", name="x" * 100_000),
        ]
    )
    _install(db_stack, model)
    session_id = await _new_session(db_stack.client)
    events = await _advance(
        db_stack.client, session_id, user_text="规划并核验工具"
    )
    assert events[-1][0] == "error"
    assert events[-1][1]["code"] == 42203
    detail = await db_stack.client.get(f"{SESSIONS_URL}/{session_id}")
    data = detail.json()["data"]
    assert data["plan_json"]["title"] == "保留执行记录"
    messages = data["messages"]
    assert messages[0]["role"] == "user"
    assert any(
        message["role"] == "tool"
        and "保留执行记录" in json.dumps(message, ensure_ascii=False)
        for message in messages
    )
    steps = [step for message in messages for step in message["steps"]]
    assert any(
        step["name"] == "plan.write" and step["state"] == "succeeded"
        for step in steps
    )


@pytest.mark.parametrize("is_reported", [False, True])
async def test_read_window_defaults_match_the_browser_capability(
    db_stack: DbStack, is_reported: bool
) -> None:
    """验证读取窗口默认参数匹配浏览器上报能力。Args: db_stack, is_reported。"""
    model = ScriptedChat(script=[_asks("dashboard.read_values", "read")])
    _install(db_stack, model)
    session_id = await _new_session(db_stack.client)
    tools = ["dashboard.read_values"]
    if is_reported:
        tools.append("capability.dashboard.read_values.v2")
    events = await _advance(
        db_stack.client, session_id, user_text="读取当前值", client_tools=tools
    )
    call = next(body for name, body in events if name == "client_tool.request")[
        "calls"
    ][0]
    expected = {"limit": 20} if is_reported else {}
    assert call["arguments"] == expected
    detail = (await db_stack.client.get(f"{SESSIONS_URL}/{session_id}")).json()[
        "data"
    ]
    requests = [
        step
        for message in detail["messages"]
        for step in message["steps"]
        if step["name"] == "dashboard.read_values"
    ]
    assert requests[0]["input_json"]["arguments"] == expected

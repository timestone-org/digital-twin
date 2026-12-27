"""验证对话回合暂停续跑、回执校验、角标连续性与失败提问保留契约。"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import pytest
from integration.conftest import DbStack
from integration.test_chat_advance_api import (
    URL,
    _advance,
    _install,
    _MarkingSearch,
    _new_session,
    _seeded_chunk,
    _seeded_with_a_figure,
)
from langchain_core.messages import AIMessage
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.models import ChatMessage, ChatSession
from knowledge_server.apps.chat.services.citations import Ledger
from knowledge_server.apps.chat.services.tools.client import (
    ASK_TOOL,
    ClientTools,
)
from knowledge_server.apps.knowledge.schemas import HitOut, LocatorOut
from llmcore.testing import ScriptedChat, asks
from llmcore.tools.registry import registry_of
from llmcore.tools.shapes import ToolSpec

pytestmark = pytest.mark.requires_postgres


def _hit_on(document_id: uuid.UUID, chunk_id: uuid.UUID) -> HitOut:
    """构造指定文档与文本块的命中记录。Args: document_id, chunk_id。"""
    return HitOut(
        chunk_id=chunk_id,
        document_id=document_id,
        document_title="冷却水系统操作规程",
        text="冷凝器出口温度不得高于 65 ℃",
        heading_path="二、运行参数",
        locator=LocatorOut(
            page=2, page_end=3, label="第 2–3 页 · 二、运行参数"
        ),
        score=0.9,
        why="关键词命中",
    )


def _search_call(call_id: str) -> AIMessage:
    """构造包含检索工具调用的模型消息。Args: call_id。"""
    return AIMessage(
        content="",
        tool_calls=[{"id": call_id, "name": "kb.search", "args": {}}],
    )


async def test_a_marker_issued_before_a_pause_still_resolves_after_it(
    db_stack: DbStack,
) -> None:
    """验证暂停前登记的角标在续跑后仍能正确解析并保留。Args: db_stack。"""
    document_id, chunk_id, _figure_id = await _seeded_with_a_figure(db_stack)
    _install(
        db_stack,
        ScriptedChat(
            script=[
                _search_call("t1"),
                asks(ASK_TOOL, "q1", question="哪台", options=[]),
                AIMessage(content="上限是 65 ℃①"),
            ]
        ),
        tools=lambda _scope, ledger: registry_of(
            (
                _MarkingSearch(_hit_on(document_id, chunk_id), ledger),
                ClientTools(),
            )
        ),
    )
    session_id = await _new_session(db_stack.client)
    await _advance(db_stack.client, session_id, user_text="上限多少")
    paused = await db_stack.client.get(f"{URL}/{session_id}")
    waiting = paused.json()["data"]["messages"][-1]["steps"][-1]
    assert waiting["state"] == "awaiting_client"
    assert set(waiting["input_json"]) == {"calls"}

    events = await _advance(
        db_stack.client,
        session_id,
        tool_results=[{"call_id": "q1", "output": {"picked": ["k1"]}}],
    )

    live = [body for name, body in events if name == "citations"]
    assert len(live) == 1
    cited = live[0]["items"]
    assert [one["chunk_id"] for one in cited] == [str(chunk_id)]
    assert cited[0]["page_end"] == 3
    assert len(cited[0]["figures"]) == 1
    detail = await db_stack.client.get(f"{URL}/{session_id}")
    assert detail.json()["data"]["messages"][-1]["citations"] == cited


@dataclass(frozen=True)
class _Sequential:
    """提供按调用顺序依次登记引用角标的检索工具替身。"""

    hits: list[HitOut]
    ledger: Ledger
    marks: list[str]
    name = "sequential"

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回替身工具的声明规格。"""
        return _MarkingSearch(self.hits[0], self.ledger).specs()

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """按顺序为下一条命中记录登记并返回角标。Args: name, arguments。"""
        del name, arguments
        made = self.ledger.mark(self.hits[len(self.marks)], "现场资料", "段")
        self.marks.append(made)
        return {"mark": made}


async def test_a_search_after_a_pause_continues_the_numbering(
    db_stack: DbStack,
) -> None:
    """验证暂停续跑后的新检索会延续既有角标编号。Args: db_stack。"""
    async with db_stack.sessions() as session:
        first = await _seeded_chunk(session)
        second = await _seeded_chunk(session)
        await session.commit()
        hits = [
            _hit_on(first.document_id, first.id),
            _hit_on(second.document_id, second.id),
        ]
    marks: list[str] = []
    _install(
        db_stack,
        ScriptedChat(
            script=[
                _search_call("t1"),
                asks(ASK_TOOL, "q1", question="哪台", options=[]),
                _search_call("t2"),
                AIMessage(content="一是①，二是②"),
            ]
        ),
        tools=lambda _scope, ledger: registry_of(
            (_Sequential(hits, ledger, marks), ClientTools())
        ),
    )
    session_id = await _new_session(db_stack.client)
    await _advance(db_stack.client, session_id, user_text="上限多少")
    events = await _advance(
        db_stack.client,
        session_id,
        tool_results=[{"call_id": "q1", "output": {"picked": ["k1"]}}],
    )

    assert marks == ["①", "②"]
    cited = next(body for name, body in events if name == "citations")
    assert [one["chunk_id"] for one in cited["items"]] == [
        str(first.id),
        str(second.id),
    ]


async def test_an_unexpected_failure_still_ends_with_an_error_frame(
    db_stack: DbStack,
) -> None:
    """验证未预期异常会转换为脱敏的错误事件帧。Args: db_stack。"""
    _install(db_stack, ScriptedChat(error=RuntimeError("内部细节不许外泄")))
    session_id = await _new_session(db_stack.client)

    events = await _advance(db_stack.client, session_id, user_text="上限多少")

    assert events[-1][0] == "error"
    assert events[-1][1]["code"] == 52325
    assert "内部细节" not in events[-1][1]["message"]


async def test_a_new_turn_moves_the_session_to_the_top(
    db_stack: DbStack,
) -> None:
    """验证新增回合会更新会话时间而不递增版本号。Args: db_stack。"""
    _install(db_stack, ScriptedChat(reply=AIMessage(content="好")))
    session_id = await _new_session(db_stack.client)
    long_ago = datetime(2020, 1, 1, tzinfo=UTC)
    async with db_stack.sessions() as session:
        await session.execute(
            update(ChatSession)
            .where(ChatSession.id == uuid.UUID(session_id))
            .values(updated_at=long_ago, title="已命名")
        )
        await session.commit()
    before = await db_stack.client.get(f"{URL}/{session_id}")

    await _advance(db_stack.client, session_id, user_text="在吗")

    after = (await db_stack.client.get(f"{URL}/{session_id}")).json()["data"]
    assert datetime.fromisoformat(after["updated_at"]) > long_ago
    assert after["row_version"] == before.json()["data"]["row_version"]


async def _max_seq(session: AsyncSession, session_id: uuid.UUID) -> int:
    """查询指定会话的当前最大消息序号。Args: session, session_id。"""
    found = await session.execute(
        select(func.coalesce(func.max(ChatMessage.seq), 0)).where(
            ChatMessage.session_id == session_id
        )
    )
    return int(found.scalar_one())


async def test_the_next_sequence_number_comes_from_the_largest_one(
    db_stack: DbStack,
) -> None:
    """验证最大消息序号随回合推进准确递增。Args: db_stack。"""
    _install(db_stack, ScriptedChat(reply=AIMessage(content="好")))
    session_id = uuid.UUID(await _new_session(db_stack.client))
    async with db_stack.sessions() as session:
        assert await _max_seq(session, session_id) == 0
    await _advance(db_stack.client, str(session_id), user_text="在吗")
    await _advance(db_stack.client, str(session_id), user_text="还在吗")
    async with db_stack.sessions() as session:
        assert await _max_seq(session, session_id) == 4


async def _paused(stack: DbStack) -> str:
    """创建停在反问步骤上的测试会话并返回其标识。Args: stack。"""
    _install(
        stack,
        ScriptedChat(
            script=[
                asks(ASK_TOOL, "q1", question="哪台", options=[]),
                AIMessage(content="1 号锅炉"),
            ]
        ),
    )
    session_id = await _new_session(stack.client)
    await _advance(stack.client, session_id, user_text="上限多少")
    return session_id


async def _messages(stack: DbStack, session_id: str) -> list[dict[str, Any]]:
    """读取指定会话的消息详情列表。Args: stack, session_id。"""
    detail = await stack.client.get(f"{URL}/{session_id}")
    return list(detail.json()["data"]["messages"])


async def test_a_receipt_for_an_unknown_call_is_refused_up_front(
    db_stack: DbStack,
) -> None:
    """验证未知调用标识的回执会被拒绝且不新增消息。Args: db_stack。"""
    session_id = await _paused(db_stack)
    before = await _messages(db_stack, session_id)

    response = await db_stack.client.post(
        f"{URL}/{session_id}:advance",
        json={
            "client_tools": [ASK_TOOL],
            "tool_results": [{"call_id": "nope", "output": {}}],
        },
    )

    assert response.status_code == 409
    assert response.json()["code"] == 42326
    assert len(await _messages(db_stack, session_id)) == len(before)


async def test_the_same_receipt_twice_runs_only_one_turn(
    db_stack: DbStack,
) -> None:
    """验证重复提交同一工具回执会被冲突拒绝。Args: db_stack。"""
    session_id = await _paused(db_stack)
    body = {
        "client_tools": [ASK_TOOL],
        "tool_results": [{"call_id": "q1", "output": {"picked": ["k1"]}}],
    }
    first = await db_stack.client.post(f"{URL}/{session_id}:advance", json=body)
    assert first.status_code == 200

    second = await db_stack.client.post(
        f"{URL}/{session_id}:advance", json=body
    )

    assert second.status_code == 409


async def test_an_answered_pause_keeps_its_stored_batch(
    db_stack: DbStack,
) -> None:
    """验证已应答的暂停步骤仍保留原有调用批次与状态。Args: db_stack。"""
    session_id = await _paused(db_stack)
    await _advance(
        db_stack.client,
        session_id,
        tool_results=[{"call_id": "q1", "output": {"picked": ["k1"]}}],
    )

    waiting = [
        step
        for message in await _messages(db_stack, session_id)
        for step in message["steps"]
        if step["kind"] == "client_tool"
    ]
    assert [one["state"] for one in waiting] == ["awaiting_client"]
    assert [one["call_id"] for one in waiting[0]["input_json"]["calls"]] == [
        "q1"
    ]


async def test_a_failed_first_question_stays_visible_and_a_retry_reuses_it(
    db_stack: DbStack,
) -> None:
    """验证失败首问保持可见并在重试成功时复用原记录。Args: db_stack。"""
    question = "上限多少"
    _install(db_stack, ScriptedChat(error=RuntimeError("内部细节不许外泄")))
    session_id = await _new_session(db_stack.client)
    for _ in range(2):
        events = await _advance(db_stack.client, session_id, user_text=question)
        assert events[-1][0] == "error"

    failed = (await db_stack.client.get(f"{URL}/{session_id}")).json()["data"]
    assert failed["last_error"] == "这一轮没跑完，请重试"
    (saved,) = failed["messages"]
    assert saved["role"] == "user"
    assert saved["content_json"]["text"] == question
    listed = (await db_stack.client.get(URL)).json()["data"]["items"]
    assert session_id in [row["id"] for row in listed]

    model = ScriptedChat(reply=AIMessage(content="好"))
    _install(db_stack, model)
    await _advance(db_stack.client, session_id, user_text=question)

    cleared = (await db_stack.client.get(f"{URL}/{session_id}")).json()["data"]
    assert cleared["last_error"] is None
    asked, answered = cleared["messages"]
    assert asked["id"] == saved["id"]
    assert asked["content_json"] == {"text": question}
    assert answered["role"] == "assistant"
    assert [one.content for one in model.seen[0]].count(question) == 1


async def test_retained_failed_question_is_visible_but_not_used_on_resume(
    db_stack: DbStack,
) -> None:
    """验证保留的失败提问可见但不进入暂停续跑上下文。Args: db_stack。"""
    model = ScriptedChat(
        script=[
            asks(ASK_TOOL, "retained-pending", question="哪台", options=[]),
            AIMessage(content="已确认设备"),
        ]
    )
    _install(db_stack, model)
    session_id = await _new_session(db_stack.client)
    await _advance(db_stack.client, session_id, user_text="先确认设备")
    async with db_stack.sessions() as session:
        session.add(
            ChatMessage(
                session_id=uuid.UUID(session_id),
                seq=3,
                role="user",
                content_json={"text": "失败的旁边提问", "turn_failed": True},
            )
        )
        await session.commit()

    detail = await db_stack.client.get(f"{URL}/{session_id}")
    saved = detail.json()["data"]["messages"][-1]
    assert saved["content_json"]["text"] == "失败的旁边提问"
    listed = await db_stack.client.get(URL)
    assert session_id in [row["id"] for row in listed.json()["data"]["items"]]

    events = await _advance(
        db_stack.client,
        session_id,
        tool_results=[{"call_id": "retained-pending", "output": "一号"}],
    )

    assert events[-1][0] == "turn.done"
    fed = [str(message.content) for message in model.seen[-1]]
    assert "失败的旁边提问" not in fed
    assert "先确认设备" in fed


async def test_a_compatible_reader_can_complete_a_retained_question(
    db_stack: DbStack,
) -> None:
    """验证重试可直接补全既有保留的失败首问记录。Args: db_stack。"""
    session_id = await _new_session(db_stack.client)
    async with db_stack.sessions() as session:
        session.add(
            ChatMessage(
                session_id=uuid.UUID(session_id),
                seq=1,
                role="user",
                content_json={"text": "首轮问题", "turn_failed": True},
            )
        )
        await session.commit()

    before = (await db_stack.client.get(f"{URL}/{session_id}")).json()["data"]
    model = ScriptedChat(reply=AIMessage(content="已查询"))
    _install(db_stack, model)

    assert (await _advance(db_stack.client, session_id, user_text="首轮问题"))[
        -1
    ][0] == "turn.done"

    after = (await db_stack.client.get(f"{URL}/{session_id}")).json()["data"]
    question, answer = after["messages"]
    assert question["id"] == before["messages"][0]["id"]
    assert question["content_json"] == {"text": "首轮问题"}
    assert answer["role"] == "assistant"
    assert [one.content for one in model.seen[0]].count("首轮问题") == 1

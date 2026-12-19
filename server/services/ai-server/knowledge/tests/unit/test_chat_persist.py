"""回合落库的序号分配：同一对话的两个回合并发落库都留得下。"""

import asyncio
import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any, cast

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import ClauseElement

from knowledge_server.apps.chat.api import advance as advance_api
from knowledge_server.apps.chat.errors import ChatToolResultMismatch
from knowledge_server.apps.chat.models import ChatMessage, ChatStep
from knowledge_server.apps.chat.schemas import ChatAdvanceIn
from knowledge_server.apps.chat.services.advance_persist import (
    TurnRecord,
    persist,
)
from llmcore.turn import TurnOutcome

CHAT = uuid.UUID("00000000-0000-7000-8000-000000000001")


class _Database:
    """已提交的消息行、会话行锁与 `(session_id, seq)` 唯一键。"""

    def __init__(self) -> None:
        self.committed: list[ChatMessage] = []
        self.row_lock = asyncio.Lock()

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        opened = _Transaction(self)
        try:
            yield cast("AsyncSession", opened)
            await asyncio.sleep(0)
            opened.commit()
        finally:
            if opened.holds_lock:
                self.row_lock.release()


class _Transaction:
    """一个事务：读已提交，写在提交时才碰唯一键。"""

    def __init__(self, database: _Database) -> None:
        self.database = database
        self.pending: list[ChatMessage] = []
        self.holds_lock = False

    async def execute(self, statement: ClauseElement) -> SimpleNamespace:
        text = str(statement.compile(dialect=postgresql.dialect()))
        if "FOR UPDATE" in text:
            await self.database.row_lock.acquire()
            self.holds_lock = True
        await asyncio.sleep(0)
        return SimpleNamespace()

    async def scalar(self, _statement: ClauseElement) -> ChatMessage | None:
        await asyncio.sleep(0)
        return max(
            self.database.committed, key=lambda row: row.seq, default=None
        )

    def add(self, row: ChatMessage) -> None:
        self.pending.append(row)

    async def flush(self) -> None:
        await asyncio.sleep(0)

    def commit(self) -> None:
        taken = {row.seq for row in self.database.committed}
        for row in self.pending:
            if row.seq in taken:
                raise IntegrityError("insert", {}, Exception("唯一键冲突"))
        self.database.committed.extend(self.pending)


def _turn(question: str) -> TurnRecord:
    return TurnRecord(
        incoming=[HumanMessage(content=question)],
        outcome=TurnOutcome(messages=[AIMessage(content="好")]),
        steps=[],
    )


async def test_two_concurrent_turns_are_both_kept_in_order() -> None:
    """⚠ 撞唯一键的那一轮模型已经答完，却整轮不落库，而且流上没有 error 帧。"""
    database = _Database()

    await asyncio.gather(
        persist(database.session, chat_session_id=CHAT, record=_turn("甲")),
        persist(database.session, chat_session_id=CHAT, record=_turn("乙")),
    )

    assert sorted(row.seq for row in database.committed) == [1, 2, 3, 4]


async def test_concurrent_duplicate_tool_receipts_reject_second_persist(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """并发携带同一 tool_call_id 回执落库时，锁内二次校验拒掉后到达的一笔。"""
    database = _Database()
    waiting_message = ChatMessage(
        id=uuid.uuid4(),
        session_id=CHAT,
        seq=1,
        role="assistant",
        content_json={
            "text": "",
            "tool_calls": [{"id": "call_1", "name": "user.ask", "args": {}}],
        },
    )
    database.committed.append(waiting_message)
    waiting_step = ChatStep(
        message_id=waiting_message.id,
        seq=1,
        kind="client_tool",
        name="user.ask",
        state="awaiting_client",
        input_json={"calls": [{"call_id": "call_1", "name": "user.ask"}]},
    )

    async def _last_context_id(
        _session: AsyncSession, _chat_id: uuid.UUID
    ) -> uuid.UUID | None:
        latest = max(database.committed, key=lambda row: row.seq, default=None)
        return latest.id if latest is not None else None

    async def _steps_of(
        _session: AsyncSession, message_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, list[ChatStep]]:
        if waiting_message.id in message_ids:
            return {waiting_message.id: [waiting_step]}
        return {}

    monkeypatch.setattr(
        "knowledge_server.apps.chat.services.client_receipts"
        ".session_crud.last_context_message_id",
        _last_context_id,
    )
    monkeypatch.setattr(
        "knowledge_server.apps.chat.services.client_receipts"
        ".session_crud.steps_of",
        _steps_of,
    )

    first = TurnRecord(
        incoming=[ToolMessage(content="ok", tool_call_id="call_1")],
        outcome=TurnOutcome(messages=[AIMessage(content="答复 1")]),
        steps=[],
    )
    second = TurnRecord(
        incoming=[ToolMessage(content="ok", tool_call_id="call_1")],
        outcome=TurnOutcome(messages=[AIMessage(content="答复 2")]),
        steps=[],
    )

    outcomes = await asyncio.gather(
        persist(database.session, chat_session_id=CHAT, record=first),
        persist(database.session, chat_session_id=CHAT, record=second),
        return_exceptions=True,
    )

    succeeded = [one for one in outcomes if one is None]
    rejected = [
        one for one in outcomes if isinstance(one, ChatToolResultMismatch)
    ]
    assert len(succeeded) == 1
    assert len(rejected) == 1
    tool_rows = [row for row in database.committed if row.role == "tool"]
    assert len(tool_rows) == 1
    assert tool_rows[0].content_json["tool_call_id"] == "call_1"


async def test_duplicate_receipt_error_frame_does_not_overwrite_session_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """并发重复回执在流尾落败时发出 error 帧，不污染健康会话的 last_error。"""
    recorded: list[str] = []

    async def _boom(
        *_args: object, **_kwargs: object
    ) -> AsyncGenerator[object]:
        if False:
            yield None
        raise ChatToolResultMismatch("重复回执")

    async def _remember(
        _deps: object, _session_id: uuid.UUID, reason: str
    ) -> None:
        recorded.append(reason)

    monkeypatch.setattr(advance_api.advance_service, "advance", _boom)
    monkeypatch.setattr(advance_api, "_remembered", _remember)

    frames = [
        frame
        async for frame in advance_api._frames(  # pyright: ignore[reportPrivateUsage]
            cast("Any", object()),
            CHAT,
            ChatAdvanceIn(user_text="hi"),
        )
    ]

    assert len(frames) == 1
    assert "event: error" in frames[0]
    assert recorded == []

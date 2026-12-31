"""验证对话回合并发落库的序号分配与重复回执拒绝契约。"""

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

CHAT = uuid.UUID("00000000-0000-7000-8000-000000000001")  # 测试对话会话 ID


class _Database:
    """模拟已提交消息存储、会话行锁与唯一键约束。"""

    def __init__(self) -> None:
        """初始化模拟数据库状态。"""
        self.committed: list[ChatMessage] = []
        self.row_lock = asyncio.Lock()

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """打开模拟事务并在结束时提交或释放锁。"""
        opened = _Transaction(self)
        try:
            yield cast("AsyncSession", opened)
            await asyncio.sleep(0)
            opened.commit()
        finally:
            if opened.holds_lock:
                self.row_lock.release()


class _Transaction:
    """模拟单个数据库事务的读写与唯一键校验行为。"""

    def __init__(self, database: _Database) -> None:
        """初始化绑定到指定模拟数据库的事务。Args: database。"""
        self.database = database
        self.pending: list[ChatMessage] = []
        self.holds_lock = False

    async def execute(self, statement: ClauseElement) -> SimpleNamespace:
        """模拟执行语句并处理行锁请求。Args: statement。"""
        text = str(statement.compile(dialect=postgresql.dialect()))
        if "FOR UPDATE" in text:
            await self.database.row_lock.acquire()
            self.holds_lock = True
        await asyncio.sleep(0)
        return SimpleNamespace()

    async def scalar(self, _statement: ClauseElement) -> ChatMessage | None:
        """返回当前已提交的最大序号消息。Args: _statement。"""
        await asyncio.sleep(0)
        return max(
            self.database.committed, key=lambda row: row.seq, default=None
        )

    def add(self, row: ChatMessage) -> None:
        """暂存待提交的消息行。Args: row。"""
        self.pending.append(row)

    async def flush(self) -> None:
        """模拟刷新挂起变更。"""
        await asyncio.sleep(0)

    def commit(self) -> None:
        """校验序号唯一性后提交挂起的消息行。"""
        taken = {row.seq for row in self.database.committed}
        for row in self.pending:
            if row.seq in taken:
                raise IntegrityError("insert", {}, Exception("唯一键冲突"))
        self.database.committed.extend(self.pending)


def _turn(question: str) -> TurnRecord:
    """构造仅含一问一答的测试回合记录。Args: question。"""
    return TurnRecord(
        incoming=[HumanMessage(content=question)],
        outcome=TurnOutcome(messages=[AIMessage(content="好")]),
        steps=[],
    )


async def test_two_concurrent_turns_are_both_kept_in_order() -> None:
    """验证同一对话并发落库的两个回合均按序保留。"""
    database = _Database()

    await asyncio.gather(
        persist(database.session, chat_session_id=CHAT, record=_turn("甲")),
        persist(database.session, chat_session_id=CHAT, record=_turn("乙")),
    )

    assert sorted(row.seq for row in database.committed) == [1, 2, 3, 4]


async def test_concurrent_duplicate_tool_receipts_reject_second_persist(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证并发提交重复工具回执时仅保留一笔并拒绝另一笔。Args: monkeypatch。"""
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
        """返回最新上下文消息 ID。Args: _session, _chat_id。"""
        latest = max(database.committed, key=lambda row: row.seq, default=None)
        return latest.id if latest is not None else None

    async def _steps_of(
        _session: AsyncSession, message_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, list[ChatStep]]:
        """返回指定消息对应的步骤映射。Args: _session, message_ids。"""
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
    """验证重复回执错误帧不会覆盖会话既有错误状态。Args: monkeypatch。"""
    recorded: list[str] = []

    async def _boom(
        *_args: object, **_kwargs: object
    ) -> AsyncGenerator[object]:
        """模拟推进时抛出重复回执异常。Args: _args, _kwargs。"""
        if False:
            yield None
        raise ChatToolResultMismatch("重复回执")

    async def _remember(
        _deps: object, _session_id: uuid.UUID, reason: str
    ) -> None:
        """记录被写入的会话错误原因。Args: _deps, _session_id, reason。"""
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

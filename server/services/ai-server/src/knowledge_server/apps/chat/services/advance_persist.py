"""负责将单回合对话的消息、执行步骤与引用依据持久化到数据库。"""

import uuid
from collections.abc import Callable, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from typing import Any

from langchain_core.messages import BaseMessage, ToolMessage
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.crud import session_crud
from knowledge_server.apps.chat.models import ChatMessage, ChatStep
from knowledge_server.apps.chat.models.message import FAILED_QUESTION_KEY
from knowledge_server.apps.chat.models.step import NAME_MAX_LENGTH
from knowledge_server.apps.chat.services import client_receipts
from knowledge_server.apps.chat.services.citations import CARRIED_KEY
from lib.logging import get_logger
from llmcore.memory import history
from llmcore.turn import TurnOutcome, TurnStep

_logger = get_logger("knowledge.chat.persist")
_UNKNOWN_STEP_NAME = "unknown_tool"  # 缺失工具名时的占位步骤名


def _safe_step_name(name: str) -> str:
    """将工具名规整为满足长度约束的非空步骤名。Args: name。"""
    cleaned = name.strip()
    if not cleaned:
        return _UNKNOWN_STEP_NAME
    return cleaned[:NAME_MAX_LENGTH]


Sessions = Callable[[], AbstractAsyncContextManager[AsyncSession]]


@dataclass(frozen=True)
class TurnRecord:
    """封装单回合需要持久化的消息、产出、步骤与引用信息。"""

    incoming: Sequence[BaseMessage]
    outcome: TurnOutcome
    steps: list[TurnStep]
    # 本回合引用依据列表，未引用时为空表
    citations: list[dict[str, Any]] = field(
        default_factory=list[dict[str, Any]]
    )
    # 暂停等待客户端时已发出的角标账本，用于续跑接续编号
    ledger: list[dict[str, Any]] = field(default_factory=list[dict[str, Any]])


async def persist(
    sessions: Sessions,
    *,
    chat_session_id: uuid.UUID,
    record: TurnRecord,
) -> None:
    """持久化单回合的输入消息、产出、执行步骤与引用依据。

    Args: sessions, chat_session_id, record。
    """
    async with sessions() as session:
        await session_crud.lock_session(session, chat_session_id)
        receipt_ids = [
            message.tool_call_id
            for message in record.incoming
            if isinstance(message, ToolMessage)
        ]
        if receipt_ids:
            await client_receipts.require_pending(
                session, chat_session_id, receipt_ids
            )
        await session_crud.touch_session(session, chat_session_id)
        last = await session_crud.last_message(session, chat_session_id)
        written = _write_messages(session, chat_session_id, last, record)
        await session.flush()
        _attach_steps(session, written, record)
        _attach_citations(written, record.citations)


def _write_messages(
    session: AsyncSession,
    chat_session_id: uuid.UUID,
    last: ChatMessage | None,
    record: TurnRecord,
) -> list[ChatMessage]:
    """将入向与产出消息写入会话并返回本次涉及的消息行。

    Args: session, chat_session_id, last, record。
    """
    incoming = [*record.incoming, *record.outcome.messages]
    seq = last.seq if last is not None else 0
    written: list[ChatMessage] = []
    for message in incoming:
        role, body = history.to_content(message)
        if (
            not written
            and last is not None
            and _same_failed_question(last, role, body)
        ):
            last.content_json = body
            written.append(last)
            continue
        seq += 1
        row = ChatMessage(
            session_id=chat_session_id,
            seq=seq,
            role=role,
            content_json=body,
        )
        session.add(row)
        written.append(row)
    return written


def _same_failed_question(
    row: ChatMessage, role: str, body: dict[str, Any]
) -> bool:
    """判断消息行是否与待写入的用户失败原问相同。

    Args: row, role, body。
    """
    return (
        role == row.role == "user"
        and row.content_json.get(FAILED_QUESTION_KEY) is True
        and row.content_json.get("text") == body.get("text")
    )


async def retain_failed_question(
    sessions: Sessions, chat_session_id: uuid.UUID, question: str
) -> None:
    """保留模型失败前已受理的原问，供用户重开会话。

    Args: sessions, chat_session_id, question。
    """
    async with sessions() as session:
        await session_crud.lock_session(session, chat_session_id)
        last = await session_crud.last_message(session, chat_session_id)
        if last is not None and _same_failed_question(
            last, "user", {"text": question}
        ):
            return
        session.add(
            ChatMessage(
                session_id=chat_session_id,
                seq=last.seq + 1 if last is not None else 1,
                role="user",
                content_json={"text": question, FAILED_QUESTION_KEY: True},
            )
        )


def _attach_citations(
    written: list[ChatMessage], citations: list[dict[str, Any]]
) -> None:
    """将引用依据挂到本回合最后一条消息上。

    Args: written, citations。
    """
    if not written or not citations:
        return
    written[-1].citations_json = citations


def _attach_steps(
    session: AsyncSession, written: list[ChatMessage], record: TurnRecord
) -> None:
    """将执行步骤与待续客户端步骤挂到本回合最后一条消息上。

    Args: session, written, record。
    """
    steps, outcome = record.steps, record.outcome
    if not written:
        _logger.warning("turn_message_missing", "本回合没有落下任何消息")
        return
    last = written[-1].id
    order = 0
    for step in steps:
        order += 1
        session.add(_row_of(last, order, step))
    if outcome.is_waiting:
        order += 1
        session.add(
            ChatStep(
                message_id=last,
                seq=order,
                kind="client_tool",
                name=_safe_step_name(outcome.pending[0].name),
                state="awaiting_client",
                input_json={
                    "calls": [
                        {
                            "call_id": call.call_id,
                            "name": call.name,
                            "arguments": call.arguments,
                        }
                        for call in outcome.pending
                    ],
                    **({CARRIED_KEY: record.ledger} if record.ledger else {}),
                },
            )
        )


def _row_of(message_id: uuid.UUID, order: int, step: TurnStep) -> ChatStep:
    """将回合步骤转换为待持久化的步骤模型。

    Args: message_id, order, step。
    """
    return ChatStep(
        message_id=message_id,
        seq=order,
        kind=step.kind,
        name=_safe_step_name(step.name),
        state="succeeded" if step.state == "succeeded" else "failed",
        input_json=step.input_json,
        output_json=step.output_json,
        error=step.error,
    )

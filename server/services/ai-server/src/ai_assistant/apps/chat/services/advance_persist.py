"""回合输入、产出与步骤的持久化。"""

import uuid
from collections.abc import Callable, Sequence
from contextlib import AbstractAsyncContextManager

from langchain_core.messages import BaseMessage
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.crud import session_crud
from ai_assistant.apps.chat.models import ChatMessage, ChatStep
from ai_assistant.apps.chat.models.step import NAME_MAX_LENGTH
from lib.logging import get_logger
from llmcore.memory import history
from llmcore.turn import TurnOutcome, TurnStep

_logger = get_logger("assistant.advance")
_UNKNOWN_STEP_NAME = "unknown_tool"  # 缺失工具名时的占位名


def _safe_step_name(name: str) -> str:
    """将工具名收敛到允许长度内。

    Args: name。
    """
    cleaned = name.strip()
    if not cleaned:
        return _UNKNOWN_STEP_NAME
    return cleaned[:NAME_MAX_LENGTH]


# 异步数据库会话工厂
Sessions = Callable[[], AbstractAsyncContextManager[AsyncSession]]


async def persist(
    sessions: Sessions,
    *,
    chat_session_id: uuid.UUID,
    incoming: Sequence[BaseMessage],
    outcome: TurnOutcome,
    steps: list[TurnStep],
) -> None:
    """持久化本回合的输入消息、产出消息与步骤。

    Args: sessions, chat_session_id, incoming, outcome, steps。
    """
    async with sessions() as session:
        await session_crud.lock_session(session, chat_session_id)
        await session_crud.touch_session(session, chat_session_id)
        rows = await session_crud.messages_of(session, chat_session_id)
        seq = max((row.seq for row in rows), default=0)
        written: list[ChatMessage] = []
        for message in [*incoming, *outcome.messages]:
            seq += 1
            role, body = history.to_content(message)
            row = ChatMessage(
                session_id=chat_session_id,
                seq=seq,
                role=role,
                content_json=body,
            )
            session.add(row)
            written.append(row)
        await session.flush()
        _attach_steps(session, written, steps, outcome)


def _attach_steps(
    session: AsyncSession,
    written: list[ChatMessage],
    steps: list[TurnStep],
    outcome: TurnOutcome,
) -> None:
    """将执行步骤与待回执调用关联到本回合末尾消息。

    Args: session, written, steps, outcome。
    """
    if not written:
        _logger.warning("turn_message_missing", "本回合没有落下任何消息")
        return
    last = written[-1].id
    order = 0
    for step in steps:
        order += 1
        session.add(_row_of(last, order, step))
    for call in outcome.pending:
        order += 1
        session.add(
            ChatStep(
                message_id=last,
                seq=order,
                kind="client_tool",
                name=_safe_step_name(call.name),
                state="awaiting_client",
                input_json={
                    "call_id": call.call_id,
                    "arguments": call.arguments,
                    **(
                        {"_mcp_confirmation_protocol": 1}
                        if call.name.startswith("mcp.")
                        else {}
                    ),
                },
            )
        )


def _row_of(message_id: uuid.UUID, order: int, step: TurnStep) -> ChatStep:
    """构造单条步骤持久化记录。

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

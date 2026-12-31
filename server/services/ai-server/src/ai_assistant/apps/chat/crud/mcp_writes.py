"""提供 MCP 写调用确认流程所需的数据读取与记录能力。"""

import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.crud import session_crud
from ai_assistant.apps.chat.errors import SessionNotFound
from ai_assistant.apps.chat.models import ChatMessage, ChatSession, ChatStep
from lib.errors import Conflict


async def lock_owner(
    session: AsyncSession, session_id: uuid.UUID, owner_id: uuid.UUID
) -> ChatSession:
    """锁定并返回归属于调用者的会话。

    Args: session, session_id, owner_id。
    """
    row = await session_crud.lock_session(session, session_id)
    if row is None or row.user_id != owner_id:
        raise SessionNotFound("会话不存在")
    return row


async def steps_of(
    session: AsyncSession, session_id: uuid.UUID
) -> list[tuple[ChatStep, int]]:
    """查询会话下的所有步骤及其所属消息序号。

    Args: session, session_id。
    """
    statement = (
        select(ChatStep, ChatMessage.seq)
        .join(ChatMessage, ChatStep.message_id == ChatMessage.id)
        .where(ChatMessage.session_id == session_id)
    )
    return [
        (row[0], row[1]) for row in (await session.execute(statement)).all()
    ]


async def has_running(session: AsyncSession, session_id: uuid.UUID) -> bool:
    """判断会话下是否存在执行中的 MCP 写操作。

    Args: session, session_id。
    """
    statement = (
        select(ChatStep.id)
        .join(ChatMessage, ChatStep.message_id == ChatMessage.id)
        .where(
            ChatMessage.session_id == session_id,
            ChatStep.kind == "client_tool",
            ChatStep.name.startswith("mcp."),
            ChatStep.state == "running",
        )
        .limit(1)
    )
    return (await session.execute(statement)).scalar_one_or_none() is not None


async def active_call(
    session: AsyncSession, session_id: uuid.UUID, call_id: str
) -> ChatStep:
    """获取当前回合下唯一的待确认客户端调用步骤。

    Args: session, session_id, call_id。
    """
    messages = await session_crud.messages_of(session, session_id)
    latest_user = max(
        (row.seq for row in messages if row.role == "user"), default=0
    )
    matches = [
        (step, seq)
        for step, seq in await steps_of(session, session_id)
        if step.kind == "client_tool"
        and (step.input_json or {}).get("call_id") == call_id
    ]
    if len(matches) != 1:
        raise Conflict("调用不存在或不唯一，不能确认")
    step, seq = matches[0]
    if step.state != "awaiting_client" or seq < latest_user:
        raise Conflict("调用已结束或不属于当前回合")
    return step


async def step_by_id(session: AsyncSession, step_id: uuid.UUID) -> ChatStep:
    """按主键读取步骤记录。

    Args: session, step_id。
    """
    step = await session.get(ChatStep, step_id)
    if step is None:
        raise Conflict("调用已删除，无法保存回执")
    return step


async def append_receipt(
    session: AsyncSession, session_id: uuid.UUID, content: dict[str, object]
) -> None:
    """在指定会话下追加一条工具回执消息。

    Args: session, session_id, content。
    """
    statement = select(func.coalesce(func.max(ChatMessage.seq), 0)).where(
        ChatMessage.session_id == session_id
    )
    latest = await session.scalar(statement)
    session.add(
        ChatMessage(
            session_id=session_id,
            seq=(int(latest) if isinstance(latest, int) else 0) + 1,
            role="tool",
            content_json=content,
        )
    )

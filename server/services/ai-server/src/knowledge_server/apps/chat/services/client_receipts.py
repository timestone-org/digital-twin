"""校验客户端工具回执与待续步骤的匹配关系，并还原暂停前的角标账本。"""

import uuid
from collections.abc import Sequence
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.crud import session_crud
from knowledge_server.apps.chat.errors import ChatToolResultMismatch
from knowledge_server.apps.chat.models import ChatMessage
from knowledge_server.apps.chat.services.citations import Cited, carried_of

AWAITING = "awaiting_client"  # 等待客户端回执的步骤状态


async def require_pending(
    session: AsyncSession, chat_session_id: uuid.UUID, call_ids: Sequence[str]
) -> None:
    """校验传入的回执 ID 是否均无重复且匹配当前待续调用。

    Args: session, chat_session_id, call_ids。
    """
    if not call_ids:
        return
    pending = await _pending_calls(session, chat_session_id)
    if len(set(call_ids)) != len(call_ids) or not set(call_ids) <= pending:
        raise ChatToolResultMismatch(
            "工具回执 id 重复或没有对应的待续调用，请刷新这条对话后再试"
        )


async def _pending_calls(
    session: AsyncSession, chat_session_id: uuid.UUID
) -> set[str]:
    """查询会话当前待续步骤正在等待的调用 ID 集合。

    Args: session, chat_session_id。
    """
    last = await session_crud.last_context_message_id(session, chat_session_id)
    if last is None:
        return set()
    steps = await session_crud.steps_of(session, [last])
    found: set[str] = set()
    for step in steps.get(last, []):
        if step.state != AWAITING or step.input_json is None:
            continue
        calls = step.input_json.get("calls")
        if not isinstance(calls, list):
            continue
        for one in cast(list[Any], calls):
            if isinstance(one, dict):
                call_id = cast(dict[str, Any], one).get("call_id")
                if isinstance(call_id, str):
                    found.add(call_id)
    return found


async def carried_ledger(
    session: AsyncSession, rows: list[ChatMessage]
) -> tuple[Cited, ...]:
    """读取会话末条待续消息所记录的角标账本。

    Args: session, rows。
    """
    if not rows:
        return ()
    steps = await session_crud.steps_of(session, [rows[-1].id])
    waiting = [
        one for one in steps.get(rows[-1].id, []) if one.state == AWAITING
    ]
    return tuple(carried_of(waiting[-1].input_json)) if waiting else ()

"""提供聊天会话的查询、创建、更新与删除业务服务。"""

import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.crud import mcp_writes as mcp_write_crud
from ai_assistant.apps.chat.crud import session_crud
from ai_assistant.apps.chat.errors import SessionNotFound, UnknownModelProfile
from ai_assistant.apps.chat.models import ChatMessage, ChatSession, ChatStep
from ai_assistant.apps.chat.schemas import (
    MessageOut,
    SessionCreateIn,
    SessionDetailOut,
    SessionOut,
    SessionUpdateIn,
    StepOut,
)
from ai_assistant.apps.chat.services.model_profiles import ModelDefaults
from lib.auth import CallerContext
from lib.errors import Conflict
from lib.logging import get_logger
from lib.web import Page, PageParams

_logger = get_logger("assistant.chat.session")


@dataclass(frozen=True)
class SessionFilters:
    """定义会话列表查询的可选过滤条件。"""

    surface_kind: str | None
    is_archived: bool | None


def visible_owner(caller: CallerContext) -> uuid.UUID:
    """返回调用者可访问的会话归属用户标识。

    Args: caller。
    """
    return caller.user_id


async def list_sessions(
    session: AsyncSession,
    *,
    caller: CallerContext,
    filters: SessionFilters,
    page: PageParams,
) -> Page[SessionOut]:
    """分页列出调用者可见的聊天会话。

    Args: session, caller, filters, page。
    """
    statement = session_crud.build_query(
        owner_id=visible_owner(caller),
        surface_kind=filters.surface_kind,
        is_archived=filters.is_archived,
    )
    rows, total = await session_crud.list_page(
        session, statement=statement, offset=page.offset, limit=page.size
    )
    return Page[SessionOut](
        items=[SessionOut.model_validate(row) for row in rows],
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_session(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    caller: CallerContext,
) -> SessionDetailOut:
    """获取指定聊天会话的详情及全部消息与步骤。

    Args: session, chat_session_id, caller。
    """
    chat_session = await require_session(
        session, chat_session_id=chat_session_id, caller=caller
    )
    messages = await session_crud.messages_of(session, chat_session.id)
    steps = await session_crud.steps_of(
        session, [message.id for message in messages]
    )
    return _to_detail_out(
        chat_session,
        messages=[
            _to_message_out(message, steps=steps.get(message.id, ()))
            for message in messages
        ],
    )


async def create_session(
    session: AsyncSession,
    *,
    caller: CallerContext,
    payload: SessionCreateIn,
    defaults: ModelDefaults,
) -> SessionOut:
    """创建归属于当前调用者的聊天会话并应用默认模型配置。

    Args: session, caller, payload, defaults（默认模型配置）。
    """
    chat_session = ChatSession(
        user_id=caller.user_id,
        title=payload.title,
        surface_kind=payload.surface_kind,
        surface_ref=payload.surface_ref,
        model_profile=defaults.profile,
        reasoning_effort=defaults.effort,
    )
    session_crud.add(session, chat_session)
    await session.flush()
    result = SessionOut.model_validate(chat_session)
    _logger.info(
        "chat_session_created",
        "会话已创建",
        session_id=str(result.id),
        surface_kind=result.surface_kind,
    )
    return result


def ensure_known_profile(chosen: str | None, known: Collection[str]) -> None:
    """校验所选模型配置是否处于可用集合内。

    Args: chosen（待校验的模型配置名）, known（可用模型配置集合）。
    """
    if chosen is not None and chosen not in known:
        raise UnknownModelProfile("这一路模型不可用")


async def update_session(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    caller: CallerContext,
    payload: SessionUpdateIn,
    known_profiles: Collection[str],
) -> SessionOut:
    """更新聊天会话的标题、归档状态或模型配置。

    Args: session, chat_session_id, caller, payload,
        known_profiles（可用模型配置集合）。
    """
    chat_session = await require_session(
        session, chat_session_id=chat_session_id, caller=caller
    )
    ensure_known_profile(payload.model_profile, known_profiles)
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        return SessionOut.model_validate(chat_session)
    session_crud.apply_changes(chat_session, changes)
    chat_session.row_version += 1
    await session.flush()
    _logger.info(
        "chat_session_updated", "会话已更新", session_id=str(chat_session.id)
    )
    return SessionOut.model_validate(chat_session)


async def delete_session(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    caller: CallerContext,
) -> None:
    """删除指定的聊天会话及其关联记录。

    Args: session, chat_session_id, caller。
    """
    chat_session = await require_session_for_update(
        session, chat_session_id=chat_session_id, caller=caller
    )
    if await mcp_write_crud.has_running(session, chat_session_id):
        raise Conflict("MCP 写操作正在执行，结果保存后才能删除会话")
    _logger.info(
        "chat_session_deleted", "会话已删除", session_id=str(chat_session.id)
    )
    await session_crud.delete(session, chat_session)


async def require_session(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    caller: CallerContext,
    should_lock: bool = False,
) -> ChatSession:
    """获取调用者可见的聊天会话，不可见或不存在时抛出未找到错误。

    Args: session, chat_session_id, caller, should_lock。
    """
    chat_session = (
        await session_crud.lock_session(session, chat_session_id)
        if should_lock
        else await session_crud.get(session, chat_session_id)
    )
    if chat_session is None or chat_session.user_id != visible_owner(caller):
        raise SessionNotFound("会话不存在")
    return chat_session


async def require_session_for_update(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    caller: CallerContext,
) -> ChatSession:
    """锁定并获取调用者可见的聊天会话，不可见或不存在时抛出未找到错误。

    Args: session, chat_session_id, caller。
    """
    return await require_session(
        session,
        chat_session_id=chat_session_id,
        caller=caller,
        should_lock=True,
    )


def _to_message_out(
    message: ChatMessage, *, steps: Sequence[ChatStep]
) -> MessageOut:
    """将消息记录及其步骤转换为对外输出模型。

    Args: message, steps。
    """
    return MessageOut(
        id=message.id,
        session_id=message.session_id,
        seq=message.seq,
        role=message.role,
        content_json=message.content_json,
        usage_json=message.usage_json,
        created_at=message.created_at,
        steps=[StepOut.model_validate(step) for step in steps],
    )


def _to_detail_out(
    chat_session: ChatSession, *, messages: Sequence[MessageOut]
) -> SessionDetailOut:
    """将会话记录及其消息列表转换为详情输出模型。

    Args: chat_session, messages。
    """
    return SessionDetailOut(
        id=chat_session.id,
        user_id=chat_session.user_id,
        title=chat_session.title,
        surface_kind=chat_session.surface_kind,
        surface_ref=chat_session.surface_ref,
        is_archived=chat_session.is_archived,
        row_version=chat_session.row_version,
        last_error=chat_session.last_error,
        created_at=chat_session.created_at,
        updated_at=chat_session.updated_at,
        messages=list(messages),
        plan_json=chat_session.plan_json,
        model_profile=chat_session.model_profile,
        reasoning_effort=chat_session.reasoning_effort,
    )

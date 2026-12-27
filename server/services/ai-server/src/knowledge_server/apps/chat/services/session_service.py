"""提供聊天会话的列表、详情、创建、更新与删除服务。"""

import uuid
from collections.abc import Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.crud import session_crud
from knowledge_server.apps.chat.errors import (
    ChatSessionNotFound,
    ChatSessionVersionConflict,
)
from knowledge_server.apps.chat.models import (
    ChatMessage,
    ChatSession,
    ChatStep,
)
from knowledge_server.apps.chat.schemas import (
    ChatCitationOut,
    ChatMessageOut,
    ChatScopeBaseOut,
    ChatSessionCreateIn,
    ChatSessionDetailOut,
    ChatSessionOut,
    ChatSessionUpdateIn,
    ChatStepOut,
)
from knowledge_server.apps.chat.services import scope as scope_service
from knowledge_server.apps.chat.services.citations import CARRIED_KEY
from knowledge_server.apps.chat.services.scope import BaseScope
from lib.auth import CallerContext
from lib.logging import get_logger
from lib.web import Page, PageParams

_logger = get_logger("knowledge.chat.session")


async def list_sessions(
    session: AsyncSession,
    *,
    caller: CallerContext,
    is_archived: bool | None,
    page: PageParams,
) -> Page[ChatSessionOut]:
    """分页查询当前调用者可见的聊天会话列表。

    Args: session, caller, is_archived（为空时不过滤）, page。
    """
    statement = session_crud.build_query(
        owner_id=caller.user_id, is_archived=is_archived
    )
    rows, total = await session_crud.list_page(
        session, statement=statement, offset=page.offset, limit=page.size
    )
    scopes = await scope_service.resolve_many(
        session, [row.base_scope_ids for row in rows]
    )
    return Page[ChatSessionOut](
        items=[
            _to_session_out(row, scope=one)
            for row, one in zip(rows, scopes, strict=True)
        ],
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_session(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    caller: CallerContext,
) -> ChatSessionDetailOut:
    """查询聊天会话详情及其全部消息与步骤。

    Args: session, chat_session_id, caller。
    """
    chat_session = await require_session(
        session, chat_session_id=chat_session_id, caller=caller
    )
    messages = await session_crud.messages_of(session, chat_session.id)
    steps = await session_crud.steps_of(
        session, [message.id for message in messages]
    )
    scope = await scope_service.resolve(session, chat_session.base_scope_ids)
    return _to_detail_out(
        chat_session,
        scope=scope,
        messages=[
            _to_message_out(message, steps=steps.get(message.id, ()))
            for message in messages
        ],
    )


async def create_session(
    session: AsyncSession,
    *,
    caller: CallerContext,
    payload: ChatSessionCreateIn,
) -> ChatSessionOut:
    """创建归属当前调用者的聊天会话。

    Args: session, caller, payload。
    """
    wanted = payload.base_scope_ids
    if wanted is None:
        chosen: list[uuid.UUID] | None = None
        resolved_scope = scope_service.ALL_BASES
    else:
        chosen, resolved_scope = await scope_service.checked(session, wanted)
    chat_session = ChatSession(
        user_id=caller.user_id, title=payload.title, base_scope_ids=chosen
    )
    session_crud.add(session, chat_session)
    await session.flush()
    result = _to_session_out(chat_session, scope=resolved_scope)
    _logger.info(
        "kb_chat_session_created",
        "对话已创建",
        session_id=str(result.id),
        is_scoped=chosen is not None,
    )
    return result


async def update_session(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    caller: CallerContext,
    payload: ChatSessionUpdateIn,
) -> ChatSessionOut:
    """更新聊天会话的标题、归档状态或检索范围。

    Args: session, chat_session_id, caller, payload。
    """
    chat_session = await require_session(
        session,
        chat_session_id=chat_session_id,
        caller=caller,
        should_lock=True,
    )
    _require_version(chat_session, payload.expected_version)
    changes = payload.model_dump(exclude_unset=True)
    changes.pop("expected_version", None)
    if not changes:
        return await _presented(session, chat_session)
    resolved_scope: BaseScope | None = None
    if "base_scope_ids" in changes:
        if payload.base_scope_ids is None:
            resolved_scope = scope_service.ALL_BASES
        else:
            chosen, resolved_scope = await scope_service.checked(
                session, payload.base_scope_ids
            )
            changes["base_scope_ids"] = chosen
    session_crud.apply_changes(chat_session, changes)
    chat_session.row_version += 1
    await session.flush()
    _logger.info(
        "kb_chat_session_updated",
        "对话已更新",
        session_id=str(chat_session.id),
        fields=sorted(changes),
    )
    if resolved_scope is not None:
        return _to_session_out(chat_session, scope=resolved_scope)
    return await _presented(session, chat_session)


def _require_version(chat_session: ChatSession, expected: int | None) -> None:
    """校验聊天会话的期望行版本是否匹配。

    Args: chat_session, expected。
    """
    if expected is None or chat_session.row_version == expected:
        return
    raise ChatSessionVersionConflict("这个对话在别处改过了，请重新载入再改")


async def _presented(
    session: AsyncSession, chat_session: ChatSession
) -> ChatSessionOut:
    """将聊天会话及其范围解析结果转换为出参对象。

    Args: session, chat_session。
    """
    scope = await scope_service.resolve(session, chat_session.base_scope_ids)
    return _to_session_out(chat_session, scope=scope)


async def delete_session(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    caller: CallerContext,
) -> None:
    """删除指定聊天会话及其关联消息与步骤。

    Args: session, chat_session_id, caller。
    """
    chat_session = await require_session(
        session, chat_session_id=chat_session_id, caller=caller
    )
    _logger.info(
        "kb_chat_session_deleted",
        "对话已删除",
        session_id=str(chat_session.id),
    )
    await session_crud.delete(session, chat_session)


async def require_session(
    session: AsyncSession,
    *,
    chat_session_id: uuid.UUID,
    caller: CallerContext,
    should_lock: bool = False,
) -> ChatSession:
    """按标识获取当前调用者可见的聊天会话，不存在时报错。

    Args: session, chat_session_id, caller, should_lock（是否锁定目标记录）。
    """
    chat_session = (
        await session.get(
            ChatSession,
            chat_session_id,
            with_for_update=True,
            populate_existing=True,
        )
        if should_lock
        else await session_crud.get(session, chat_session_id)
    )
    if chat_session is None or chat_session.user_id != caller.user_id:
        raise ChatSessionNotFound("对话不存在")
    return chat_session


def _to_message_out(
    message: ChatMessage, *, steps: Sequence[ChatStep]
) -> ChatMessageOut:
    """将消息实体连同步骤与引用转换为出参对象。

    Args: message, steps。
    """
    return ChatMessageOut(
        id=message.id,
        session_id=message.session_id,
        seq=message.seq,
        role=message.role,
        content_json=message.content_json,
        usage_json=message.usage_json,
        created_at=message.created_at,
        steps=[_step_out(step) for step in steps],
        citations=[
            ChatCitationOut.model_validate(one)
            for one in message.citations_json or []
        ],
    )


def _step_out(step: ChatStep) -> ChatStepOut:
    """将步骤实体转换为出参对象并移除内部角标账本。

    Args: step。
    """
    made = ChatStepOut.model_validate(step)
    if made.input_json is None or CARRIED_KEY not in made.input_json:
        return made
    kept = {k: v for k, v in made.input_json.items() if k != CARRIED_KEY}
    return made.model_copy(update={"input_json": kept})


def _to_session_out(
    chat_session: ChatSession, *, scope: BaseScope
) -> ChatSessionOut:
    """将会话实体与范围信息转换为出参对象。

    Args: chat_session, scope。
    """
    return ChatSessionOut(
        id=chat_session.id,
        user_id=chat_session.user_id,
        title=chat_session.title,
        base_scope=_scope_out(scope),
        is_archived=chat_session.is_archived,
        row_version=chat_session.row_version,
        last_error=chat_session.last_error,
        created_at=chat_session.created_at,
        updated_at=chat_session.updated_at,
    )


def _scope_out(scope: BaseScope) -> list[ChatScopeBaseOut] | None:
    """将知识库范围对象转换为出参列表。

    Args: scope。
    """
    if scope.bases is None:
        return None
    return [
        ChatScopeBaseOut(
            base_id=one.base_id, name=one.name, is_missing=one.is_missing
        )
        for one in scope.bases
    ]


def _to_detail_out(
    chat_session: ChatSession,
    *,
    scope: BaseScope,
    messages: Sequence[ChatMessageOut],
) -> ChatSessionDetailOut:
    """将会话实体、范围信息与消息列表转换为详情出参对象。

    Args: chat_session, scope, messages。
    """
    return ChatSessionDetailOut(
        id=chat_session.id,
        user_id=chat_session.user_id,
        title=chat_session.title,
        base_scope=_scope_out(scope),
        is_archived=chat_session.is_archived,
        row_version=chat_session.row_version,
        last_error=chat_session.last_error,
        created_at=chat_session.created_at,
        updated_at=chat_session.updated_at,
        messages=list(messages),
    )

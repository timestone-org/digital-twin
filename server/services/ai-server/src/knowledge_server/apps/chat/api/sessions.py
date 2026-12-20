"""提供知识库对话会话的查询、创建、更新与删除接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.deps import WriteContext, get_write_context
from knowledge_server.apps.chat.schemas import (
    ChatSessionCreateIn,
    ChatSessionDetailOut,
    ChatSessionOut,
    ChatSessionUpdateIn,
)
from knowledge_server.apps.chat.services import session_service
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.deps import get_session, require
from knowledge_server.settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, Page, PageParams, ok, page_params

router = APIRouter(prefix=f"{API_PREFIX}/chat-sessions", tags=["chat"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
PageDep = Annotated[PageParams, Depends(page_params)]
UseDep = Annotated[CallerContext, Depends(require(KNOWLEDGE_USE))]
WriteDep = Annotated[WriteContext, Depends(get_write_context)]
ArchivedDep = Annotated[bool | None, Query()]


@router.get(
    "", response_model=ApiResponse[Page[ChatSessionOut]], summary="对话列表"
)
async def list_sessions(
    session: SessionDep,
    page: PageDep,
    caller: UseDep,
    is_archived: ArchivedDep = None,
) -> ApiResponse[Page[ChatSessionOut]]:
    """分页列出可见对话会话。Args: session, page, caller, is_archived。"""
    return ok(
        await session_service.list_sessions(
            session, caller=caller, is_archived=is_archived, page=page
        )
    )


@router.post(
    "",
    response_model=ApiResponse[ChatSessionOut],
    status_code=status.HTTP_201_CREATED,
    summary="新建对话",
)
async def create_session(
    payload: ChatSessionCreateIn,
    session: SessionDep,
    response: Response,
    write: WriteDep,
) -> ApiResponse[ChatSessionOut]:
    """创建新的对话会话。Args: payload, session, response, write。"""
    created = await write.run_once(
        endpoint="create_kb_chat_session",
        model=ChatSessionOut,
        action=lambda: session_service.create_session(
            session, caller=write.caller, payload=payload
        ),
    )
    response.headers["Location"] = f"{API_PREFIX}/chat-sessions/{created.id}"
    return ok(created, message="对话已创建")


@router.get(
    "/{session_id}",
    response_model=ApiResponse[ChatSessionDetailOut],
    summary="对话详情",
)
async def read_session(
    session_id: uuid.UUID, session: SessionDep, caller: UseDep
) -> ApiResponse[ChatSessionDetailOut]:
    """查询对话会话详情及历史消息。Args: session_id, session, caller。"""
    return ok(
        await session_service.get_session(
            session, chat_session_id=session_id, caller=caller
        )
    )


@router.patch(
    "/{session_id}",
    response_model=ApiResponse[ChatSessionOut],
    summary="更新对话",
)
async def update_session(
    session_id: uuid.UUID,
    payload: ChatSessionUpdateIn,
    session: SessionDep,
    caller: UseDep,
) -> ApiResponse[ChatSessionOut]:
    """更新对话会话标题、归档状态或检索范围。

    Args: session_id, payload, session, caller。
    """
    updated = await session_service.update_session(
        session, chat_session_id=session_id, caller=caller, payload=payload
    )
    return ok(updated, message="对话已更新")


@router.delete(
    "/{session_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除对话",
)
async def delete_session(
    session_id: uuid.UUID, session: SessionDep, caller: UseDep
) -> Response:
    """删除指定对话会话及其关联记录。Args: session_id, session, caller。"""
    await session_service.delete_session(
        session, chat_session_id=session_id, caller=caller
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)

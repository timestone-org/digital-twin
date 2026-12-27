"""提供会话的列表、创建、详情、更新与删除接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.deps import (
    REQUIRE_USE,
    ModelDefaultsLoader,
    get_known_profiles,
    get_model_defaults,
    get_write_context,
)
from ai_assistant.apps.chat.schemas import (
    SessionCreateIn,
    SessionDetailOut,
    SessionOut,
    SessionUpdateIn,
    SurfaceKind,
)
from ai_assistant.apps.chat.services import session_service
from ai_assistant.apps.chat.services.session_service import SessionFilters
from ai_assistant.deps import get_session
from ai_assistant.settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, Page, PageParams, ok, page_params
from lib.web.write_gate import WriteGate

router = APIRouter(prefix=f"{API_PREFIX}/sessions", tags=["chat-session"])


def get_filters(
    surface_kind: Annotated[SurfaceKind | None, Query()] = None,
    is_archived: Annotated[bool | None, Query()] = None,
) -> SessionFilters:
    """构造会话列表的可选过滤条件。

    Args: surface_kind, is_archived。
    """
    return SessionFilters(surface_kind=surface_kind, is_archived=is_archived)


SessionDep = Annotated[AsyncSession, Depends(get_session)]
# 默认模型配置按需加载器依赖
DefaultsLoaderDep = Annotated[ModelDefaultsLoader, Depends(get_model_defaults)]
# 在册模型档位依赖
ProfilesDep = Annotated[tuple[str, ...], Depends(get_known_profiles)]
PageDep = Annotated[PageParams, Depends(page_params)]
UseDep = Annotated[CallerContext, Depends(REQUIRE_USE)]
WriteDep = Annotated[WriteGate, Depends(get_write_context)]
FilterDep = Annotated[SessionFilters, Depends(get_filters)]


@router.get(
    "", response_model=ApiResponse[Page[SessionOut]], summary="会话列表"
)
async def list_sessions(
    session: SessionDep, page: PageDep, caller: UseDep, filters: FilterDep
) -> ApiResponse[Page[SessionOut]]:
    """分页列出调用者可见的会话。

    Args: session, page, caller, filters。
    """
    return ok(
        await session_service.list_sessions(
            session, caller=caller, filters=filters, page=page
        )
    )


@router.post(
    "",
    response_model=ApiResponse[SessionOut],
    status_code=status.HTTP_201_CREATED,
    summary="创建会话",
)
async def create_session(
    payload: SessionCreateIn,
    session: SessionDep,
    response: Response,
    write: WriteDep,
    defaults: DefaultsLoaderDep,
) -> ApiResponse[SessionOut]:
    """创建新会话，支持幂等键重放。

    Args: payload, session, response, write, defaults。
    """

    async def action() -> SessionOut:
        """读取默认模型配置并创建新会话。"""
        return await session_service.create_session(
            session,
            caller=write.caller,
            payload=payload,
            defaults=await defaults(),
        )

    created = await write.run_once(
        endpoint="create_chat_session",
        model=SessionOut,
        action=action,
    )
    response.headers["Location"] = f"{API_PREFIX}/sessions/{created.id}"
    return ok(created, message="会话已创建")


@router.get(
    "/{session_id}",
    response_model=ApiResponse[SessionDetailOut],
    summary="会话详情",
)
async def read_session(
    session_id: uuid.UUID, session: SessionDep, caller: UseDep
) -> ApiResponse[SessionDetailOut]:
    """获取指定会话的详情及其消息与步骤。

    Args: session_id, session, caller。
    """
    return ok(
        await session_service.get_session(
            session, chat_session_id=session_id, caller=caller
        )
    )


@router.patch(
    "/{session_id}",
    response_model=ApiResponse[SessionOut],
    summary="更新会话",
)
async def update_session(
    session_id: uuid.UUID,
    payload: SessionUpdateIn,
    session: SessionDep,
    caller: UseDep,
    profiles: ProfilesDep,
) -> ApiResponse[SessionOut]:
    """更新会话标题、归档状态或选用模型。

    Args: session_id, payload, session, caller, profiles。
    """
    updated = await session_service.update_session(
        session,
        chat_session_id=session_id,
        caller=caller,
        payload=payload,
        known_profiles=profiles,
    )
    return ok(updated, message="会话已更新")


@router.delete(
    "/{session_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除会话",
)
async def delete_session(
    session_id: uuid.UUID, session: SessionDep, caller: UseDep
) -> Response:
    """删除指定会话及其关联消息与步骤。

    Args: session_id, session, caller。
    """
    await session_service.delete_session(
        session, chat_session_id=session_id, caller=caller
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)

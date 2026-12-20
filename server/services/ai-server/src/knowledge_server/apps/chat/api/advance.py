"""提供知识库对话回合流式推进接口。

本接口采用事件流响应，详见 ADR-0023。
"""

import uuid
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.crud import session_crud
from knowledge_server.apps.chat.deps import get_advance_deps
from knowledge_server.apps.chat.errors import (
    ChatToolResultMismatch,
    ChatTurnFailed,
)
from knowledge_server.apps.chat.schemas import ChatAdvanceIn
from knowledge_server.apps.chat.services import advance_service, client_receipts
from knowledge_server.apps.chat.services.citations import (
    CitationsFound,
    as_json,
)
from knowledge_server.apps.chat.services.session_service import (
    require_session,
)
from knowledge_server.apps.chat.services.title_service import SessionTitled
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.deps import get_session, require
from knowledge_server.settings import API_PREFIX
from lib.auth import CallerContext
from lib.errors import AppError
from lib.logging import current_log_context, get_logger
from lib.web import ClosingStreamingResponse, closing_iterator
from llmcore.output import events
from llmcore.turn import TurnDelta, TurnEvent, TurnStep

router = APIRouter(prefix=f"{API_PREFIX}/chat-sessions", tags=["chat"])

_logger = get_logger("knowledge.chat.advance")

AdvanceDep = Annotated[advance_service.AdvanceDeps, Depends(get_advance_deps)]
SessionDep = Annotated[AsyncSession, Depends(get_session)]
UseDep = Annotated[CallerContext, Depends(require(KNOWLEDGE_USE))]

# 事件流响应头
_STREAM_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
_CRASHED = "这一轮没跑完，请重试"  # 回合异常终止时的通用提示文案


@router.post("/{session_id}:advance", summary="推进一个回合（事件流）")
async def advance_turn(
    session_id: uuid.UUID,
    payload: ChatAdvanceIn,
    session: SessionDep,
    deps: AdvanceDep,
    caller: UseDep,
) -> StreamingResponse:
    """推进指定对话的一个回合。

    Args: session_id, payload, session, deps, caller。
    """
    await require_session(session, chat_session_id=session_id, caller=caller)
    await client_receipts.require_pending(
        session, session_id, [one.call_id for one in payload.tool_results]
    )
    stream = _frames(deps, session_id, payload)
    return ClosingStreamingResponse(
        stream, media_type="text/event-stream", headers=_STREAM_HEADERS
    )


async def _frames(
    deps: advance_service.AdvanceDeps,
    session_id: uuid.UUID,
    payload: ChatAdvanceIn,
) -> AsyncIterator[str]:
    """输出回合推进的事件帧序列。Args: deps, session_id, payload。"""
    trace_id = current_log_context().trace_id or ""
    try:
        async with closing_iterator(
            advance_service.advance(
                deps, chat_session_id=session_id, payload=_to_input(payload)
            )
        ) as items:
            async for item in items:
                yield _frame_of(item)
    except AppError as error:
        _logger.warning("kb_turn_failed", "回合失败", code=error.code)
        if not isinstance(error, ChatToolResultMismatch):
            await _remembered(deps, session_id, str(error))
        yield events.error_frame(error.code, str(error), trace_id)
    except Exception as error:
        _logger.error("kb_turn_crashed", "回合异常终止", error=error)
        await _remembered(deps, session_id, _CRASHED)
        yield events.error_frame(ChatTurnFailed.code, _CRASHED, trace_id)


async def _remembered(
    deps: advance_service.AdvanceDeps, session_id: uuid.UUID, reason: str
) -> None:
    """记录回合失败原因至会话。Args: deps, session_id, reason。"""
    try:
        async with deps.sessions() as session:
            await session_crud.record_error(session, session_id, reason)
    except Exception as error:
        _logger.warning(
            "kb_turn_error_unrecorded", "回合失败原因没记下", error=error
        )


def _frame_of(item: TurnEvent | SessionTitled | CitationsFound) -> str:
    """将回合产出事件序列化为流帧。Args: item。"""
    if isinstance(item, TurnDelta):
        return events.delta_frame(item)
    if isinstance(item, TurnStep):
        return events.step_frame(item)
    if isinstance(item, SessionTitled):
        return events.frame(
            "session_titled",
            {"title": item.title, "row_version": item.row_version},
        )
    if isinstance(item, CitationsFound):
        return events.frame("citations", {"items": as_json(item.items)})
    return events.outcome_frame(item)


def _to_input(payload: ChatAdvanceIn) -> advance_service.AdvanceInput:
    """将请求载荷转换为回合推进输入。Args: payload。"""
    return advance_service.AdvanceInput(
        user_text=payload.user_text,
        reasoning_effort=payload.reasoning_effort,
        tool_results=[
            advance_service.ClientToolResult(
                call_id=result.call_id,
                output=result.output,
                error=result.error,
            )
            for result in payload.tool_results
        ],
        client_tools=tuple(payload.client_tools),
    )

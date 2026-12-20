"""提供推进回合的流式事件端点（豁免统一信封，详见 ADR-0023）。"""

import uuid
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.apps.chat.deps import get_advance_deps
from ai_assistant.apps.chat.schemas.advance import AdvanceIn
from ai_assistant.apps.chat.services import advance_service
from ai_assistant.apps.chat.services.perception import UnsupportedInput, vision
from ai_assistant.apps.chat.services.perception.decoders.image import (
    normalised_data_uri,
)
from ai_assistant.apps.chat.services.planning.plan import PlanUpdate
from ai_assistant.apps.chat.services.session_service import require_session
from ai_assistant.deps import get_session, require
from ai_assistant.settings import API_PREFIX
from lib.auth import CallerContext
from lib.errors import AppError, InfraError, ValidationFailed
from lib.logging import current_log_context, get_logger
from lib.web import ClosingStreamingResponse, closing_iterator
from llmcore.output import events
from llmcore.output.payloads import ContextPayload
from llmcore.turn.types import (
    TurnDelta,
    TurnStep,
)

router = APIRouter(prefix=f"{API_PREFIX}/sessions", tags=["turn"])

_logger = get_logger("assistant.api.advance")

AdvanceDep = Annotated[advance_service.AdvanceDeps, Depends(get_advance_deps)]
SessionDep = Annotated[AsyncSession, Depends(get_session)]
UseDep = Annotated[CallerContext, Depends(require(ASSISTANT_USE))]

# 禁用缓冲的流式响应头
_STREAM_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}


@router.post("/{session_id}:advance", summary="推进一个回合（事件流）")
async def advance_turn(
    session_id: uuid.UUID,
    payload: AdvanceIn,
    session: SessionDep,
    deps: AdvanceDep,
    caller: UseDep,
) -> StreamingResponse:
    """推进指定回合并以事件流逐帧输出。

    Args: session_id, payload, session, deps, caller。
    """
    await require_session(session, chat_session_id=session_id, caller=caller)
    images = _checked_images(payload)
    results = _checked_tool_results(payload)
    stream = _frames(deps, session_id, _to_input(payload, images, results))
    return ClosingStreamingResponse(
        stream, media_type="text/event-stream", headers=_STREAM_HEADERS
    )


def _checked_images(payload: AdvanceIn) -> list[str]:
    """校验并规范化用户上传图片的数据 URI。

    Args: payload。
    """
    checked: list[str] = []
    for at, uri in enumerate(payload.user_images, start=1):
        try:
            checked.append(normalised_data_uri(uri, f"第 {at} 张图"))
        except UnsupportedInput as error:
            raise ValidationFailed(str(error)) from error
    return checked


def _checked_tool_results(
    payload: AdvanceIn,
) -> list[advance_service.ClientToolResult]:
    """校验并规范化工具回执中的图片数据 URI。

    Args: payload。
    """
    checked: list[advance_service.ClientToolResult] = []
    for at, result in enumerate(payload.tool_results, start=1):
        output = result.output
        if result.error is None and vision.is_image(output):
            try:
                output = normalised_data_uri(str(output), f"第 {at} 条工具截图")
            except UnsupportedInput as error:
                raise ValidationFailed(str(error)) from error
        checked.append(
            advance_service.ClientToolResult(
                call_id=result.call_id,
                output=output,
                error=result.error,
            )
        )
    return checked


async def _frames(
    deps: advance_service.AdvanceDeps,
    session_id: uuid.UUID,
    turn_input: advance_service.AdvanceInput,
) -> AsyncIterator[str]:
    """将回合事件流逐帧序列化为 SSE 文本，异常转为错误帧。

    Args: deps, session_id, turn_input。
    """
    trace_id = current_log_context().trace_id or ""
    try:
        async with closing_iterator(
            advance_service.advance(
                deps,
                chat_session_id=session_id,
                payload=turn_input,
            )
        ) as items:
            async for item in items:
                yield _frame_of(item)
    except AppError as error:
        _logger.warning("turn_failed", "回合失败", code=error.code)
        yield events.error_frame(error.code, str(error), trace_id)
    except Exception as error:
        _logger.error("turn_crashed", "回合异常中断", error=error)
        yield events.error_frame(
            InfraError.code, "助手内部错误，请稍后重试", trace_id
        )


def _frame_of(item: advance_service.AdvanceEvent) -> str:
    """将单条回合事件序列化为 SSE 帧。

    Args: item。
    """
    if isinstance(item, TurnDelta):
        return events.delta_frame(item)
    if isinstance(item, TurnStep):
        return events.step_frame(item)
    if isinstance(item, PlanUpdate):
        return events.plan_frame(item.plan)
    if isinstance(item, ContextPayload):
        return events.frame(events.EVENT_CONTEXT, item.model_dump())
    return events.outcome_frame(item)


def _to_input(
    payload: AdvanceIn,
    images: list[str],
    results: list[advance_service.ClientToolResult] | None = None,
) -> advance_service.AdvanceInput:
    """将推进请求载荷组装为回合输入对象。

    Args: payload, images, results。
    """
    resolved_results = (
        results if results is not None else _checked_tool_results(payload)
    )
    return advance_service.AdvanceInput(
        surface_kind=payload.surface_kind,
        surface_label=payload.surface_label,
        surface_context=payload.surface_context,
        client_tools=payload.client_tools,
        user_text=payload.user_text,
        user_images=images,
        tool_results=resolved_results,
    )

"""独立工作流助手的建议生成接口。"""

import asyncio
from collections.abc import AsyncIterator, Coroutine
from contextlib import aclosing
from typing import Annotated, cast

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import StreamingResponse

from ai_assistant.apps.workflow.errors import WorkflowProposalDisconnected
from ai_assistant.apps.workflow.schemas import (
    WorkflowProposalIn,
    WorkflowProposalOut,
)
from ai_assistant.apps.workflow.services import (
    generate_proposal,
    proposal_updates,
)
from ai_assistant.container import Container
from ai_assistant.deps import get_container, require
from ai_assistant.settings import API_PREFIX
from ai_assistant.upstream.identity import caller_headers
from lib.auth import CallerContext
from lib.errors import AppError, InfraError
from lib.logging import current_log_context, get_logger
from lib.web import ApiResponse, ClosingStreamingResponse, ok
from llmcore.output import events

MODELING_VIEW = "modeling:view"  # 建模查看权限
MODELING_MANAGE = "modeling:manage"  # 建模管理权限
router = APIRouter(prefix=API_PREFIX, tags=["workflow-proposal"])
_logger = get_logger("assistant.api.workflow")
_EVENT_STREAM = "text/event-stream"  # 事件流媒体类型
_STREAM_HEADERS = {  # 事件流响应头
    "Cache-Control": "no-cache",
    "Vary": "Accept",
    "X-Accel-Buffering": "no",
}

ContainerDep = Annotated[Container, Depends(get_container)]
ManageDep = Annotated[
    CallerContext, Depends(require(MODELING_VIEW, MODELING_MANAGE))
]


@router.post(
    "/workflow-proposals:generate",
    response_model=ApiResponse[WorkflowProposalOut],
    responses={
        200: {"content": {_EVENT_STREAM: {"schema": {"type": "string"}}}}
    },
    summary="生成工作流建议",
)
async def suggest_workflow(
    body: WorkflowProposalIn,
    request: Request,
    response: Response,
    container: ContainerDep,
    _actor: ManageDep,
) -> ApiResponse[WorkflowProposalOut] | StreamingResponse:
    """生成工作流建议。Args: body, request, response, container, _actor。"""
    instructions = cast("str", request.app.state.workflow_instructions)
    headers = caller_headers(request.headers)
    if _accepts_events(request):
        return ClosingStreamingResponse(
            _proposal_frames(container, headers, body, instructions),
            media_type=_EVENT_STREAM,
            headers=_STREAM_HEADERS,
        )
    response.headers["Vary"] = "Accept"
    work = generate_proposal(container, headers, body, instructions)
    return ok(await until_disconnected(request, work))


def _accepts_events(request: Request) -> bool:
    """判断请求是否接受事件流响应。Args: request。"""
    return any(
        item.strip().lower() == _EVENT_STREAM
        for item in request.headers.get("Accept", "").split(",")
    )


async def _proposal_frames(
    container: Container,
    headers: dict[str, str],
    body: WorkflowProposalIn,
    instructions: str,
) -> AsyncIterator[str]:
    """生成工作流建议的事件流帧。

    Args: container, headers, body, instructions。
    """
    trace_id = current_log_context().trace_id or ""
    try:
        async with aclosing(
            proposal_updates(container, headers, body, instructions)
        ) as updates:
            async for update in updates:
                if isinstance(update, WorkflowProposalOut):
                    yield events.frame(
                        events.EVENT_DONE, update.model_dump(mode="json")
                    )
                else:
                    yield events.frame(events.EVENT_STEP, {"phase": update})
    except AppError as error:
        _logger.warning(
            "workflow_proposal_failed", "工作流建议生成失败", code=error.code
        )
        yield events.error_frame(error.code, error.message, trace_id)
    except Exception as error:
        _logger.error(
            "workflow_proposal_crashed",
            "工作流建议异常中断",
            error_type=type(error).__name__,
        )
        yield events.error_frame(
            InfraError.code, "工作流助手暂时不可用，请稍后重试", trace_id
        )


async def _watch_disconnect(request: Request) -> None:
    """等待客户端断开连接事件。Args: request。"""
    while (await request.receive())["type"] != "http.disconnect":
        pass


async def until_disconnected(
    request: Request, work: Coroutine[object, object, WorkflowProposalOut]
) -> WorkflowProposalOut:
    """执行任务并在请求断开时取消。Args: request, work。"""
    operation = asyncio.create_task(work)
    disconnect = asyncio.create_task(_watch_disconnect(request))
    try:
        done, _ = await asyncio.wait(
            (operation, disconnect), return_when=asyncio.FIRST_COMPLETED
        )
        if operation not in done:
            raise WorkflowProposalDisconnected("工作流建议已停止")
        return operation.result()
    finally:
        operation.cancel()
        disconnect.cancel()
        await asyncio.gather(operation, disconnect, return_exceptions=True)

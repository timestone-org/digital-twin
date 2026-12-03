"""独立工作流助手的建议生成接口。"""

import asyncio
from collections.abc import Coroutine
from typing import Annotated, cast

from fastapi import APIRouter, Depends, Request

from ai_assistant.apps.workflow.errors import WorkflowProposalDisconnected
from ai_assistant.apps.workflow.schemas import (
    WorkflowProposalIn,
    WorkflowProposalOut,
)
from ai_assistant.apps.workflow.services import generate_proposal
from ai_assistant.container import Container
from ai_assistant.deps import get_container, require
from ai_assistant.settings import API_PREFIX
from ai_assistant.upstream.identity import caller_headers
from lib.auth import CallerContext
from lib.web import ApiResponse, ok

MODELING_VIEW = "modeling:view"
MODELING_MANAGE = "modeling:manage"
router = APIRouter(prefix=API_PREFIX, tags=["workflow-proposal"])

ContainerDep = Annotated[Container, Depends(get_container)]
ManageDep = Annotated[
    CallerContext, Depends(require(MODELING_VIEW, MODELING_MANAGE))
]


@router.post(
    "/workflow-proposals:generate",
    response_model=ApiResponse[WorkflowProposalOut],
    summary="生成工作流建议",
)
async def suggest_workflow(
    body: WorkflowProposalIn,
    request: Request,
    container: ContainerDep,
    _actor: ManageDep,
) -> ApiResponse[WorkflowProposalOut]:
    """根据画布与运行反馈生成候选图。

    Args: body, request, container, _actor。
    """
    instructions = cast("str", request.app.state.workflow_instructions)
    work = generate_proposal(
        container, caller_headers(request.headers), body, instructions
    )
    return ok(await until_disconnected(request, work))


async def _watch_disconnect(request: Request) -> None:
    while (await request.receive())["type"] != "http.disconnect":
        pass


async def until_disconnected(
    request: Request, work: Coroutine[object, object, WorkflowProposalOut]
) -> WorkflowProposalOut:
    """浏览器停止时取消仍在途的工作。Args: request, work。"""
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

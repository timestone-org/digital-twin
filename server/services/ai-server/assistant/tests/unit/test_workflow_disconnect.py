"""工作流建议请求断开后，取消在途模型任务。"""

import asyncio

import pytest
from starlette.requests import Request
from starlette.types import Message

from ai_assistant.apps.workflow.api import until_disconnected
from ai_assistant.apps.workflow.errors import WorkflowProposalDisconnected
from ai_assistant.apps.workflow.schemas import WorkflowProposalOut


async def test_disconnected_request_cancels_the_active_proposal() -> None:
    started, finished = asyncio.Event(), asyncio.Event()

    async def work() -> WorkflowProposalOut:
        started.set()
        try:
            await asyncio.Future()
        finally:
            finished.set()
        raise AssertionError("the work should be cancelled")

    async def receive() -> Message:
        await started.wait()
        return {"type": "http.disconnect"}

    request = Request({"type": "http"}, receive=receive)
    with pytest.raises(WorkflowProposalDisconnected):
        await until_disconnected(request, work())
    assert finished.is_set()

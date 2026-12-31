"""工作流建议请求断开后，取消在途模型任务。"""

import asyncio

import pytest
from starlette.requests import Request
from starlette.types import Message

from ai_assistant.apps.workflow.api import until_disconnected
from ai_assistant.apps.workflow.errors import WorkflowProposalDisconnected
from ai_assistant.apps.workflow.schemas import WorkflowProposalOut


async def test_disconnected_request_cancels_the_active_proposal() -> None:
    """验证客户端断开连接时会取消正在执行的建议任务。"""
    started, finished = asyncio.Event(), asyncio.Event()

    async def work() -> WorkflowProposalOut:
        """模拟挂起直至被取消的建议生成任务。"""
        started.set()
        try:
            await asyncio.Future()
        finally:
            finished.set()
        raise AssertionError("the work should be cancelled")

    async def receive() -> Message:
        """在任务启动后发送断开连接消息。"""
        await started.wait()
        return {"type": "http.disconnect"}

    request = Request({"type": "http"}, receive=receive)
    with pytest.raises(WorkflowProposalDisconnected):
        await until_disconnected(request, work())
    assert finished.is_set()

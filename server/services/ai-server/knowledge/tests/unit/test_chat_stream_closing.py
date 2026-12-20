"""验证知识库 SSE 对话在客户端断连时立即取消后台模型任务。"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Any, cast

import pytest

from knowledge_server.apps.chat.api.advance import _frames
from knowledge_server.apps.chat.schemas import ChatAdvanceIn
from knowledge_server.apps.chat.services import advance_service
from knowledge_server.apps.chat.services.scope import ALL_BASES
from lib.web import ClosingStreamingResponse
from llmcore.tools.registry import ToolRegistry


async def test_knowledge_sse_disconnect_cancels_model_immediately(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证客户端断连后后台模型生成任务被立即取消。Args: monkeypatch。"""
    model_cancelled = asyncio.Event()
    body_sent = asyncio.Event()

    class _SlowModel:
        """输出首帧后持续等待直至被取消的模拟模型。"""

        async def respond(
            self,
            *,
            choice: Any,
            messages: Any,
            tools: Any,
            on_delta: Any = None,
        ) -> Any:
            """推送首段增量并等待取消信号。

            Args: choice, messages, tools, on_delta。
            """
            del choice, messages, tools
            if on_delta is not None:
                on_delta("text", "first-token")
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                model_cancelled.set()
                raise

    @asynccontextmanager
    async def _sessions() -> AsyncGenerator[Any]:
        """提供模拟会话上下文。"""
        yield object()

    async def _fake_load(*_args: object, **_kwargs: object) -> Any:
        """返回空对话上下文。Args: _args, _kwargs。"""
        return advance_service.LoadedContext(
            rows=[], summary=None, scope=ALL_BASES
        )

    async def _fake_summary(*_args: object, **_kwargs: object) -> None:
        """返回空摘要。Args: _args, _kwargs。"""
        return None  # noqa: RET501

    monkeypatch.setattr(advance_service, "load_context", _fake_load)
    monkeypatch.setattr(advance_service, "_summary_of", _fake_summary)

    deps = advance_service.AdvanceDeps(
        sessions=_sessions,
        model=cast("Any", _SlowModel()),
        tools=lambda _scope, _ledger: ToolRegistry(
            providers=(), specs=(), owners={}
        ),
        summarizer=cast("Any", object()),
    )
    response = ClosingStreamingResponse(
        _frames(deps, uuid.uuid4(), ChatAdvanceIn(user_text="压力上限")),
        media_type="text/event-stream",
    )

    async def _send(message: Any) -> None:
        """在发送响应体时模拟下游阻塞。Args: message。"""
        if message["type"] == "http.response.body":
            body_sent.set()
            await asyncio.sleep(5)

    async def _receive() -> dict[str, Any]:
        """在首段响应发送后模拟断连事件。"""
        await body_sent.wait()
        return {"type": "http.disconnect"}

    await response(
        {"type": "http", "asgi": {"spec_version": "2.3"}},
        _receive,
        _send,
    )

    assert model_cancelled.is_set() is True

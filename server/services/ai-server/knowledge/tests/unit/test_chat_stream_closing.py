"""知识库 SSE 对话断连时立即取消后台模型任务。"""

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
    """ASGI 2.3 在 send() 阻塞时断连，后台 stream_turn 任务无需 GC 即刻取消。"""
    model_cancelled = asyncio.Event()
    body_sent = asyncio.Event()

    class _SlowModel:
        async def respond(
            self,
            *,
            choice: Any,
            messages: Any,
            tools: Any,
            on_delta: Any = None,
        ) -> Any:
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
        yield object()

    async def _fake_load(*_args: object, **_kwargs: object) -> Any:
        return advance_service.LoadedContext(
            rows=[], summary=None, scope=ALL_BASES
        )

    async def _fake_summary(*_args: object, **_kwargs: object) -> None:
        return None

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
        if message["type"] == "http.response.body":
            body_sent.set()
            await asyncio.sleep(5)

    async def _receive() -> dict[str, Any]:
        await body_sent.wait()
        return {"type": "http.disconnect"}

    await response(
        {"type": "http", "asgi": {"spec_version": "2.3"}},
        _receive,
        _send,
    )

    assert model_cancelled.is_set() is True

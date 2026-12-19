"""助手 SSE 对话断连时立即取消后台模型任务。"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Any, cast

import pytest

from ai_assistant.apps.chat.api.advance import _frames
from ai_assistant.apps.chat.services import advance_service
from lib.web import ClosingStreamingResponse
from llmcore.ports import ModelChoice


async def test_assistant_sse_disconnect_cancels_model_immediately(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """ASGI 2.3 在 send() 阻塞时断连，后台 stream_context 立即取消。"""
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
            rows=[],
            plan=None,
            summary=None,
            choice=ModelChoice(kind="chat", profile="default"),
        )

    async def _fake_summary(*_args: object, **_kwargs: object) -> None:
        return None

    async def _fake_invalidate(*_args: object, **_kwargs: object) -> None:
        return None

    monkeypatch.setattr(advance_service, "load_context", _fake_load)
    monkeypatch.setattr(advance_service, "_summary_of", _fake_summary)
    monkeypatch.setattr(
        advance_service.mcp_writes, "invalidate_pending", _fake_invalidate
    )

    deps = advance_service.AdvanceDeps(
        sessions=_sessions,
        model=cast("Any", _SlowModel()),
        server_tools=cast("Any", lambda _n, _a: None),
        summarizer=cast("Any", lambda _p: None),
    )
    payload = advance_service.AdvanceInput(
        surface_kind="dashboard-editor", user_text="hello"
    )
    response = ClosingStreamingResponse(
        _frames(deps, uuid.uuid4(), payload),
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

"""验证流式推进开流后发生异常时输出 error 帧并保留错误码契约。"""

import json
import uuid
from collections.abc import AsyncIterator
from typing import Any

import pytest

from ai_assistant.apps.chat.api import advance as advance_api
from ai_assistant.apps.chat.errors import SessionNotFound
from ai_assistant.apps.chat.schemas.advance import AdvanceIn
from ai_assistant.apps.chat.services import advance_service
from lib.errors import ValidationFailed
from llmcore.turn.types import TurnDelta


async def _collect(stream: AsyncIterator[str]) -> list[str]:
    """收集异步事件流中的全部帧。

    Args: stream。
    """
    return [frame async for frame in stream]


def _crashing(error: Exception) -> Any:
    """构造输出半句后抛出指定异常的假推进函数。

    Args: error。
    """

    async def advance(*_args: object, **_kwargs: object) -> AsyncIterator[Any]:
        """先产出文本增量再抛出预设异常。

        Args: _args, _kwargs。
        """
        yield TurnDelta(channel="text", text="半句")
        raise error

    return advance


def _last_event(frames: list[str]) -> tuple[str, dict[str, Any]]:
    """解析最后一帧的事件名与 JSON 载荷。

    Args: frames。
    """
    lines = frames[-1].strip().splitlines()
    event = next(line for line in lines if line.startswith("event:"))
    data = next(line for line in lines if line.startswith("data:"))
    return event.split(":", 1)[1].strip(), json.loads(data.split(":", 1)[1])


async def test_an_unexpected_error_ends_with_an_error_frame(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未预期异常会收尾为带 trace_id 的 50000 错误帧。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        advance_api.advance_service, "advance", _crashing(RuntimeError("坏"))
    )
    frames = await _collect(
        advance_api._frames(  # pyright: ignore[reportPrivateUsage]
            object(),  # pyright: ignore[reportArgumentType]
            uuid.uuid4(),
            advance_api._to_input(  # pyright: ignore[reportPrivateUsage]
                AdvanceIn(surface_kind="dashboard-editor", user_text="你好"),
                [],
                [],
            ),
        )
    )
    event, data = _last_event(frames)
    assert event == "error"
    assert data["code"] == 50000
    assert "trace_id" in data
    assert "坏" not in data["message"]


async def test_an_app_error_keeps_its_own_code(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证应用异常在错误帧中保留自身错误码。

    Args: monkeypatch。
    """
    monkeypatch.setattr(
        advance_api.advance_service,
        "advance",
        _crashing(ValidationFailed("不收")),
    )
    frames = await _collect(
        advance_api._frames(  # pyright: ignore[reportPrivateUsage]
            object(),  # pyright: ignore[reportArgumentType]
            uuid.uuid4(),
            advance_api._to_input(  # pyright: ignore[reportPrivateUsage]
                AdvanceIn(surface_kind="dashboard-editor", user_text="你好"),
                [],
                [],
            ),
        )
    )
    event, data = _last_event(frames)
    assert event == "error"
    assert data["code"] == ValidationFailed.code


async def test_load_context_raises_session_not_found_when_missing() -> None:
    """验证会话记录缺失时加载上下文抛出 SessionNotFound 而非静默降级。"""

    class _MissingSession:
        """始终返回空会话记录的模拟异步会话。"""

        async def get(self, _model: object, _ident: object) -> None:
            """模拟按主键查询会话返回空值。Args: _model, _ident。"""
            del _model, _ident

    with pytest.raises(SessionNotFound, match="会话不存在"):
        await advance_service.load_context(
            _MissingSession(),  # pyright: ignore[reportArgumentType]
            chat_session_id=uuid.uuid4(),
            payload=advance_service.AdvanceInput(
                surface_kind="dashboard-editor", user_text="你好"
            ),
        )

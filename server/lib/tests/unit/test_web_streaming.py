"""流式响应与嵌套异步迭代器关闭工具单元测试。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import suppress
from typing import Any

from lib.web import ClosingStreamingResponse, closing_iterator


class _PlainAsyncIterator:
    """不实现 aclose 的最小异步迭代器，用于验证分支兼容。"""

    def __init__(self, items: list[str]) -> None:
        self._items = iter(items)

    def __aiter__(self) -> AsyncIterator[str]:
        return self

    async def __anext__(self) -> str:
        try:
            return next(self._items)
        except StopIteration as error:
            raise StopAsyncIteration from error


async def test_closing_streaming_response_cancels_on_asgi_23_disconnect() -> (
    None
):
    """ASGI 2.3 在 send() 挂起期间收到断连时，立即关闭生成器并取消后台任务。"""
    cancelled = asyncio.Event()
    body_sent = asyncio.Event()
    never = asyncio.Event()

    async def _worker() -> None:
        try:
            await never.wait()
        except asyncio.CancelledError:
            cancelled.set()
            raise

    async def _stream() -> AsyncIterator[str]:
        task = asyncio.create_task(_worker())
        try:
            yield "data: first\n\n"
            yield "data: second\n\n"
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    response = ClosingStreamingResponse(
        _stream(), media_type="text/event-stream"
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

    # 无需等待 GC，ASGI 返回时后台任务已立即取消
    assert cancelled.is_set() is True


async def test_closing_streaming_response_handles_plain_async_iterator() -> (
    None
):
    """不支持 aclose 的异步迭代器也能完整发完响应。"""
    chunks: list[bytes] = []
    response = ClosingStreamingResponse(
        _PlainAsyncIterator(["hello", " world"]), media_type="text/plain"
    )

    async def _send(message: Any) -> None:
        if message["type"] == "http.response.body":
            chunks.append(message["body"])

    async def _receive() -> dict[str, Any]:
        await asyncio.sleep(5)
        return {"type": "http.disconnect"}

    await response(
        {"type": "http", "asgi": {"spec_version": "2.3"}},
        _receive,
        _send,
    )

    assert b"".join(chunks) == b"hello world"


async def test_closing_iterator_closes_generator_on_early_break() -> None:
    """提前跳出循环时，closing_iterator 立即执行内层生成器的 finally。"""
    closed = False

    async def _inner() -> AsyncIterator[int]:
        nonlocal closed
        try:
            yield 1
            yield 2
        finally:
            closed = True

    seen: list[int] = []
    async with closing_iterator(_inner()) as items:
        async for item in items:
            seen.append(item)
            break

    assert seen == [1]
    assert closed is True


async def test_closing_iterator_handles_plain_iterator() -> None:
    """不含 aclose 的迭代器通过 closing_iterator 时正常消费退出。"""
    async with closing_iterator(_PlainAsyncIterator(["a", "b"])) as items:
        seen = [item async for item in items]

    assert seen == ["a", "b"]

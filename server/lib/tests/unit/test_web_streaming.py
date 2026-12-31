"""流式响应与嵌套异步迭代器关闭工具单元测试。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import suppress
from typing import Any

from lib.web import ClosingStreamingResponse, closing_iterator


class _PlainAsyncIterator:
    """不提供 aclose 方法的最小异步迭代器替身。"""

    def __init__(self, items: list[str]) -> None:
        """初始化待产出元素序列。

        Args: items。
        """
        self._items = iter(items)

    def __aiter__(self) -> AsyncIterator[str]:
        """返回异步迭代器自身。"""
        return self

    async def __anext__(self) -> str:
        """产出下一个元素或在耗尽时结束迭代。"""
        try:
            return next(self._items)
        except StopIteration as error:
            raise StopAsyncIteration from error


async def test_closing_streaming_response_cancels_on_asgi_23_disconnect() -> (
    None
):
    """验证 ASGI 2.3 断连时会关闭流并取消其关联任务。"""
    cancelled = asyncio.Event()
    body_sent = asyncio.Event()
    never = asyncio.Event()

    async def _worker() -> None:
        """持续等待并在被取消时记录取消事件。"""
        try:
            await never.wait()
        except asyncio.CancelledError:
            cancelled.set()
            raise

    async def _stream() -> AsyncIterator[str]:
        """产出事件流数据并在关闭时取消后台任务。"""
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
        """模拟发送响应体并挂起等待断连。

        Args: message。
        """
        if message["type"] == "http.response.body":
            body_sent.set()
            await asyncio.sleep(5)

    async def _receive() -> dict[str, Any]:
        """在响应体发送后模拟客户端断开事件。"""
        await body_sent.wait()
        return {"type": "http.disconnect"}

    await response(
        {"type": "http", "asgi": {"spec_version": "2.3"}},
        _receive,
        _send,
    )

    assert cancelled.is_set() is True


async def test_closing_streaming_response_handles_plain_async_iterator() -> (
    None
):
    """验证不支持 aclose 的异步迭代器可完整输出响应内容。"""
    chunks: list[bytes] = []
    response = ClosingStreamingResponse(
        _PlainAsyncIterator(["hello", " world"]), media_type="text/plain"
    )

    async def _send(message: Any) -> None:
        """收集发送的响应体分片。

        Args: message。
        """
        if message["type"] == "http.response.body":
            chunks.append(message["body"])

    async def _receive() -> dict[str, Any]:
        """模拟延后到达的客户端断开事件。"""
        await asyncio.sleep(5)
        return {"type": "http.disconnect"}

    await response(
        {"type": "http", "asgi": {"spec_version": "2.3"}},
        _receive,
        _send,
    )

    assert b"".join(chunks) == b"hello world"


async def test_closing_iterator_closes_generator_on_early_break() -> None:
    """验证提前跳出迭代时关闭包装器会立即清理内层异步生成器。"""
    closed = False

    async def _inner() -> AsyncIterator[int]:
        """产出整数序列并在关闭时标记已关闭状态。"""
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
    """验证不支持 aclose 的迭代器可通过关闭包装器正常消费。"""
    async with closing_iterator(_PlainAsyncIterator(["a", "b"])) as items:
        seen = [item async for item in items]

    assert seen == ["a", "b"]

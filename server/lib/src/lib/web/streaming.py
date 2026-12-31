"""提供在流结束或断连时及时关闭异步迭代器的流式响应工具。"""

from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import cast

import anyio
from fastapi.responses import StreamingResponse
from starlette.types import Send

_CLOSE_TIMEOUT_S = 5.0  # 异步迭代器关闭超时秒数


async def _aclose_if_supported(iterator: object) -> None:
    """在支持异步关闭时限时关闭给定迭代器。

    Args: iterator。
    """
    close = getattr(iterator, "aclose", None)
    if callable(close):
        with anyio.move_on_after(_CLOSE_TIMEOUT_S, shield=True):
            await cast("Callable[[], Awaitable[None]]", close)()


@asynccontextmanager
async def closing_iterator[ItemT](
    iterator: AsyncIterator[ItemT],
) -> AsyncGenerator[AsyncIterator[ItemT]]:
    """在上下文退出时关闭异步迭代器。

    Args: iterator。
    """
    try:
        yield iterator
    finally:
        await _aclose_if_supported(iterator)


class ClosingStreamingResponse(StreamingResponse):
    """在流结束或客户端断开时关闭底层异步迭代器的流式响应。"""

    async def stream_response(self, send: Send) -> None:
        """发送流式响应并在退出时关闭底层迭代器。

        Args: send。
        """
        try:
            await super().stream_response(send)
        finally:
            await _aclose_if_supported(self.body_iterator)

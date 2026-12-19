"""流式响应与嵌套异步迭代器关闭工具，避免断连后后台任务依赖 GC 才取消。"""

from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import cast

import anyio
from fastapi.responses import StreamingResponse
from starlette.types import Send

# ⚠ 断连清理必须屏蔽已取消的外层 CancelScope，同时设上限防异常生成器永久阻塞
_CLOSE_TIMEOUT_S = 5.0


async def _aclose_if_supported(iterator: object) -> None:
    close = getattr(iterator, "aclose", None)
    if callable(close):
        with anyio.move_on_after(_CLOSE_TIMEOUT_S, shield=True):
            await cast("Callable[[], Awaitable[None]]", close)()


@asynccontextmanager
async def closing_iterator[ItemT](
    iterator: AsyncIterator[ItemT],
) -> AsyncGenerator[AsyncIterator[ItemT]]:
    """退出时立即关闭支持 aclose 的异步迭代器。Args: iterator。"""
    try:
        yield iterator
    finally:
        await _aclose_if_supported(iterator)


class ClosingStreamingResponse(StreamingResponse):
    """在流结束或客户端断开时立即关闭底层异步迭代器的流式响应。"""

    async def stream_response(self, send: Send) -> None:
        """发送流式响应并在退出时关闭底层迭代器。Args: send。"""
        try:
            await super().stream_response(send)
        finally:
            await _aclose_if_supported(self.body_iterator)

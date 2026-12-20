"""将 WebSocket 连接适配为语音中继客户端连接协议。"""

import asyncio

from fastapi import WebSocket, WebSocketDisconnect

from knowledge_server.apps.speech.services.bridge import (
    BrowserGone,
    ClientFrame,
)

DISCONNECT = "websocket.disconnect"  # 连接断开事件类型
SEND_TIMEOUT_S = 5.0  # 单帧发送超时秒数


class StarletteSocket:
    """语音中继使用的客户端 WebSocket 连接适配器。"""

    def __init__(self, websocket: WebSocket) -> None:
        """绑定已建立的 WebSocket 连接实例。

        Args: websocket。
        """
        self._websocket = websocket

    async def receive(self) -> ClientFrame:
        """接收单帧客户端音频或控制消息。"""
        try:
            message = await self._websocket.receive()
        except RuntimeError as error:
            raise BrowserGone from error
        if message["type"] == DISCONNECT:
            raise BrowserGone
        data = message.get("bytes")
        if isinstance(data, bytes):
            return data
        text = message.get("text")
        return text if isinstance(text, str) else ""

    async def send_json(self, message: dict[str, object]) -> None:
        """向客户端发送结构化消息帧。

        Args: message。
        """
        try:
            async with asyncio.timeout(SEND_TIMEOUT_S):
                await self._websocket.send_json(message)
        except (WebSocketDisconnect, RuntimeError, TimeoutError) as error:
            raise BrowserGone from error

    async def close(self, code: int) -> None:
        """按指定状态码关闭客户端连接。

        Args: code。
        """
        try:
            await self._websocket.close(code=code)
        except (WebSocketDisconnect, RuntimeError) as error:
            raise BrowserGone from error

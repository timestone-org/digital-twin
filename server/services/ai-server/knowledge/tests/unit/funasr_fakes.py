"""提供用于测试语音识别协议的模拟 FunASR 服务端。"""

import asyncio
import json
import threading
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass, field
from typing import cast

from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.exceptions import ConnectionClosed
from websockets.typing import Subprotocol

BINARY = Subprotocol("binary")  # 音频传输子协议
ONLINE = "2pass-online"  # 在线增量识别模式名
OFFLINE = "2pass-offline"  # 离线终稿识别模式名
START_TIMEOUT_S = 5.0  # 服务启动与停止等待超时


def frame(mode: str, text: str, *, is_final: bool) -> str:
    """构造 FunASR 响应帧文本。

    Args: mode, text, is_final。
    """
    return json.dumps(
        {"mode": mode, "text": text, "wav_name": "fake", "is_final": is_final}
    )


@dataclass(frozen=True)
class Script:
    """定义模拟 FunASR 服务端的应答与断连剧本。"""

    online: tuple[str, ...] = ()
    every: int = 1
    offline: str = ""
    has_final: bool = True
    drop_after: int | None = None


@dataclass
class FakeFunAsr:
    """模拟 FunASR 识别服务并记录收到的消息与握手信息。"""

    script: Script = field(default_factory=Script)
    messages: list[bytes | str] = field(default_factory=list)
    subprotocol: str | None = None
    authorization: str | None = None
    path: str | None = None

    def init(self) -> dict[str, object]:
        """解析并返回首条初始化文本消息。"""
        first = next(one for one in self.messages if isinstance(one, str))
        return cast("dict[str, object]", json.loads(first))

    def audio(self) -> list[bytes]:
        """返回已收到的全部二进制音频帧。"""
        return [one for one in self.messages if isinstance(one, bytes)]

    async def handle(self, connection: ServerConnection) -> None:
        """处理单条 WebSocket 连接并按剧本应答。

        Args: connection。
        """
        self.subprotocol = connection.subprotocol
        if connection.request is not None:
            self.authorization = connection.request.headers.get("Authorization")
            self.path = connection.request.path
        count = 0
        try:
            async for message in connection:
                self.messages.append(message)
                if isinstance(message, bytes):
                    count += 1
                    if self._should_drop(count):
                        await connection.close()
                        return
                    await self._reply_online(connection, count)
                    continue
                if self._is_end(message) and self.script.has_final:
                    await connection.send(
                        frame(OFFLINE, self.script.offline, is_final=True)
                    )
        except ConnectionClosed:
            return

    def _should_drop(self, count: int) -> bool:
        """判断是否需要在当前音频帧数处断开连接。

        Args: count。
        """
        limit = self.script.drop_after
        return limit is not None and count >= limit

    @staticmethod
    def _is_end(message: str) -> bool:
        """判断文本消息是否表示语音输入结束。

        Args: message。
        """
        parsed = cast("dict[str, object]", json.loads(message))
        return parsed.get("is_speaking") is False

    async def _reply_online(
        self, connection: ServerConnection, count: int
    ) -> None:
        """按剧本间隔发送在线增量识别结果。

        Args: connection, count。
        """
        script = self.script
        if count % script.every:
            return
        index = count // script.every - 1
        if index < len(script.online):
            await connection.send(
                frame(ONLINE, script.online[index], is_final=False)
            )

    @asynccontextmanager
    async def serving(self) -> AsyncIterator[str]:
        """启动异步模拟服务并返回访问地址。"""
        async with serve(
            self.handle, "127.0.0.1", 0, subprotocols=[BINARY]
        ) as server:
            yield _url_of(server)

    @contextmanager
    def threaded(self) -> Iterator[str]:
        """在独立上下文中运行模拟服务供同步客户端使用。"""
        ready = threading.Event()
        stopping = threading.Event()
        urls: list[str] = []

        def run() -> None:
            """运行模拟服务的独立入口。"""
            asyncio.run(self._serve_until(stopping, ready, urls))

        worker = threading.Thread(target=run, daemon=True)
        worker.start()
        if not ready.wait(START_TIMEOUT_S):
            raise RuntimeError("假 FunASR 没起来")
        try:
            yield urls[0]
        finally:
            stopping.set()
            worker.join(START_TIMEOUT_S)

    async def _serve_until(
        self,
        stopping: threading.Event,
        ready: threading.Event,
        urls: list[str],
    ) -> None:
        """托管模拟服务直至收到停止信号。

        Args: stopping, ready, urls。
        """
        async with serve(
            self.handle, "127.0.0.1", 0, subprotocols=[BINARY]
        ) as server:
            urls.append(_url_of(server))
            ready.set()
            await asyncio.get_running_loop().run_in_executor(
                None, stopping.wait
            )


def _url_of(server: Server) -> str:
    """获取已启动服务的本地 WebSocket 地址。

    Args: server。
    """
    port = server.sockets[0].getsockname()[1]
    return f"ws://127.0.0.1:{port}"

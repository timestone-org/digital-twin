"""提供支持摘流窗口与共享排空截止时刻的 HTTP 服务启动入口。"""

import asyncio
import socket
import time
from contextlib import suppress
from types import FrameType
from typing import override

import uvicorn
from fastapi import FastAPI

from lib.config import HttpAppSettings
from lib.lifespan import LifespanRunner


class HttpServer(uvicorn.Server):
    """在终止信号到达时先撤回就绪状态再执行优雅关停的 HTTP 服务器。"""

    def __init__(self, app: FastAPI, settings: HttpAppSettings) -> None:
        """初始化 HTTP 服务器及其摘流与生命周期配置。

        Args: app, settings。
        """
        runner = app.state.lifespan_runner
        if not isinstance(runner, LifespanRunner):
            raise TypeError("HTTP 应用缺少共享生命周期")
        super().__init__(
            uvicorn.Config(
                app,
                host=settings.app_http_host,
                port=settings.app_http_port,
                log_config=None,
                access_log=False,
            )
        )
        self._runner = runner
        self._withdraw_s = settings.app_readiness_withdraw_s
        self._withdraw_until: float | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._force = asyncio.Event()

    def _signal_force(self) -> None:
        """通知等待中的摘流流程立即进入强制退出。"""
        loop = self._loop
        if loop is not None and not loop.is_closed():
            loop.call_soon_threadsafe(self._force.set)
            return
        self._force.set()

    @override
    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        """启动服务器监听并记录运行事件循环。

        Args: sockets。
        """
        self._loop = asyncio.get_running_loop()
        await super().startup(sockets=sockets)

    @override
    def handle_exit(self, sig: int, frame: FrameType | None) -> None:
        """处理退出信号并触发就绪状态撤回或强制退出。

        Args: sig, frame。
        """
        if self._withdraw_until is None:
            window = self._withdraw_s if self._runner.gate.is_ready else 0.0
            self._withdraw_until = time.monotonic() + window
            self._runner.withdraw()
        super().handle_exit(sig, frame)
        if self.force_exit:
            self._signal_force()

    @override
    async def shutdown(
        self, sockets: list[socket.socket] | None = None
    ) -> None:
        """等待摘流窗口结束、设置排空截止时刻并关闭服务器。

        Args: sockets。
        """
        loop = asyncio.get_running_loop()
        self._loop = loop
        if self._withdraw_until is not None and not self.force_exit:
            remaining = self._withdraw_until - time.monotonic()
            with suppress(TimeoutError):
                await asyncio.wait_for(self._force.wait(), timeout=remaining)
        self._runner.shutdown_deadline_s = (
            loop.time() + self._runner.drain_timeout_s
        )
        await super().shutdown(sockets)

    @override
    async def _wait_tasks_to_complete(self) -> None:
        """在共享排空截止时刻内等待在途请求完成。"""
        async with asyncio.timeout_at(self._runner.shutdown_deadline_s):
            await super()._wait_tasks_to_complete()


def serve_http(app: FastAPI, settings: HttpAppSettings) -> None:
    """按给定应用与配置启动 HTTP 监听服务。

    Args: app, settings。
    """
    HttpServer(app, settings).run()

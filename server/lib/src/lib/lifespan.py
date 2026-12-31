"""提供组件启动与关停钩子的显式顺序编排与就绪状态管理能力。

关停顺序由各钩子显式声明，约束详见 docs/agents/runtime-resilience.md §8。
"""

import asyncio
import signal
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from types import FrameType

from lib.logging.logger import get_logger

_logger = get_logger("lib.lifespan")

AsyncAction = Callable[[], Awaitable[None]]

# 触发关停的进程信号
TERMINATION_SIGNALS = (signal.SIGTERM, signal.SIGINT)


async def wait_for_termination() -> None:
    """等待终止信号到达后返回。"""
    loop = asyncio.get_running_loop()
    stopped = asyncio.Event()
    for number in TERMINATION_SIGNALS:
        _install_handler(loop, number, stopped)
    await stopped.wait()


def _install_handler(
    loop: asyncio.AbstractEventLoop,
    number: signal.Signals,
    stopped: asyncio.Event,
) -> None:
    """注册指定终止信号的停止通知回调。

    Args: loop, number, stopped。
    """
    try:
        loop.add_signal_handler(number, stopped.set)
    except NotImplementedError:

        def _handle(_number: int, _frame: FrameType | None) -> None:
            """在信号回调中安全触发停止通知。

            Args: _number, _frame。
            """
            loop.call_soon_threadsafe(stopped.set)

        signal.signal(number, _handle)


@dataclass(frozen=True)
class LifespanHook:
    """描述单个组件的启停动作及显式执行顺序。"""

    name: str
    startup: AsyncAction | None = None
    shutdown: AsyncAction | None = None
    startup_order: int = 100
    shutdown_order: int = 100


@dataclass
class ReadinessGate:
    """对外维护并公开当前就绪状态及原因。"""

    is_ready: bool = False
    reason: str = "starting"

    def open(self) -> None:
        """将就绪状态置为就绪。"""
        self.is_ready = True
        self.reason = "ok"

    def close(self, reason: str) -> None:
        """将就绪状态置为未就绪并记录原因。

        Args: reason。
        """
        self.is_ready = False
        self.reason = reason


@dataclass
class LifespanRunner:
    """按显式顺序协调组件启停并管理就绪状态与关停预算。"""

    hooks: Sequence[LifespanHook]
    gate: ReadinessGate = field(default_factory=ReadinessGate)
    drain_timeout_s: float = 20.0
    drain_floor_s: float = 1.0

    shutdown_deadline_s: float | None = field(default=None, init=False)
    _is_withdrawn: bool = field(default=False, init=False)

    def withdraw(self) -> None:
        """关闭就绪闸并阻止未完成的启动流程重新开启。"""
        self._is_withdrawn = True
        self.gate.close("shutting_down")

    async def startup(self) -> None:
        """按启动顺序依次执行钩子，任一失败时回滚已启动及预建资源。"""
        shutdown_only = [
            hook
            for hook in self.hooks
            if hook.startup is None and hook.shutdown is not None
        ]
        reached: list[LifespanHook] = []
        for hook in sorted(self.hooks, key=lambda item: item.startup_order):
            if hook.startup is not None:
                try:
                    await hook.startup()
                except BaseException:
                    self.gate.close("startup_failed")
                    rollback = [
                        *reached,
                        *(
                            item
                            for item in shutdown_only
                            if item not in reached
                        ),
                    ]
                    await self._stop_all(rollback)
                    raise
                _logger.info("component_started", "", component=hook.name)
            reached.append(hook)
        if not self._is_withdrawn:
            self.gate.open()

    async def shutdown(self) -> None:
        """先摘除就绪状态，再按关停顺序依次停止全部钩子。"""
        self.gate.close("shutting_down")
        try:
            await self._stop_all(self.hooks)
        finally:
            self._is_withdrawn = False
            self.shutdown_deadline_s = None

    async def _stop_all(self, hooks: Sequence[LifespanHook]) -> None:
        """在共享关停预算内按关停顺序停止给定钩子。

        Args: hooks。
        """
        loop = asyncio.get_running_loop()
        deadline = self.shutdown_deadline_s
        if deadline is None:
            deadline = loop.time() + self.drain_timeout_s
        floor = min(self.drain_floor_s, self.drain_timeout_s)
        for hook in sorted(hooks, key=lambda item: item.shutdown_order):
            budget = max(deadline - loop.time(), floor)
            await self._stop_one(hook, budget)

    async def _stop_one(self, hook: LifespanHook, budget_s: float) -> None:
        """在给定预算内执行单个钩子的关停动作。

        Args: hook, budget_s。
        """
        if hook.shutdown is None:
            return
        try:
            async with asyncio.timeout(budget_s):
                await hook.shutdown()
        except Exception as error:
            _logger.error(
                "component_stop_failed",
                "组件关停失败",
                component=hook.name,
                error=error,
            )
        else:
            _logger.info("component_stopped", "", component=hook.name)

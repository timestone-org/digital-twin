"""验证服务启停编排、就绪闸门与退出信号等待契约。"""

import asyncio
import contextlib
import signal
from unittest import mock

import pytest

from lib.lifespan import (
    LifespanHook,
    LifespanRunner,
    ReadinessGate,
    wait_for_termination,
)


def recorder() -> tuple[list[str], object]:
    """创建事件记录列表及对应的异步钩子工厂。"""
    log: list[str] = []

    def make(name: str):
        """构造记录指定名称的异步钩子。Args: name。"""

        async def action() -> None:
            """追加当前步骤名称到记录列表。"""
            log.append(name)

        return action

    return log, make


async def test_startup_follows_declared_order() -> None:
    """验证组件启动严格遵循声明的启动顺序。"""
    log, make = recorder()
    runner = LifespanRunner(
        hooks=(
            LifespanHook("b", startup=make("b"), startup_order=20),
            LifespanHook("a", startup=make("a"), startup_order=10),
        )
    )
    await runner.startup()
    assert log == ["a", "b"]


async def test_shutdown_order_is_not_the_reverse_of_startup() -> None:
    """验证组件关停遵循显式关停顺序而非启动顺序逆序。"""
    log, make = recorder()
    runner = LifespanRunner(
        hooks=(
            LifespanHook(
                "archiver",
                startup=make("start:archiver"),
                shutdown=make("stop:archiver"),
                startup_order=10,
                shutdown_order=99,
            ),
            LifespanHook(
                "api",
                startup=make("start:api"),
                shutdown=make("stop:api"),
                startup_order=20,
                shutdown_order=10,
            ),
        )
    )
    await runner.startup()
    log.clear()
    await runner.shutdown()
    assert log == ["stop:api", "stop:archiver"]


async def test_readiness_opens_after_startup_and_closes_on_shutdown() -> None:
    """验证就绪闸门在启动后开启并在关停时关闭。"""
    runner = LifespanRunner(hooks=())
    assert not runner.gate.is_ready
    await runner.startup()
    assert runner.gate.is_ready
    await runner.shutdown()
    assert not runner.gate.is_ready
    assert runner.gate.reason == "shutting_down"


async def test_a_failing_component_does_not_block_the_others() -> None:
    """验证单个组件关停失败不会阻断其余组件执行关停。"""
    log, make = recorder()

    async def explode() -> None:
        """模拟抛出异常的关停钩子。"""
        raise RuntimeError("stuck")

    runner = LifespanRunner(
        hooks=(
            LifespanHook("bad", shutdown=explode, shutdown_order=10),
            LifespanHook("good", shutdown=make("good"), shutdown_order=20),
        )
    )
    await runner.shutdown()
    assert log == ["good"]


async def test_a_hanging_component_is_bounded_by_the_drain_timeout() -> None:
    """验证关停阶段挂起的组件会受排空超时限制。"""
    log, make = recorder()

    async def hang() -> None:
        """模拟长时间阻塞的关停钩子。"""
        await asyncio.sleep(5)

    runner = LifespanRunner(
        hooks=(
            LifespanHook("hang", shutdown=hang, shutdown_order=10),
            LifespanHook("good", shutdown=make("good"), shutdown_order=20),
        ),
        drain_timeout_s=0.05,
    )
    await runner.shutdown()
    assert log == ["good"]


async def test_startup_failure_propagates_and_leaves_gate_closed() -> None:
    """验证启动失败会向上传播且保持就绪闸门关闭。"""

    async def explode() -> None:
        """模拟抛出异常的启动钩子。"""
        raise RuntimeError("cannot start")

    runner = LifespanRunner(hooks=(LifespanHook("bad", startup=explode),))
    with pytest.raises(RuntimeError):
        await runner.startup()
    assert not runner.gate.is_ready


def test_gate_reports_the_reason_it_was_closed() -> None:
    """验证就绪闸门会记录关闭原因。"""
    gate = ReadinessGate()
    gate.open()
    gate.close("draining")
    assert (gate.is_ready, gate.reason) == (False, "draining")


async def test_termination_wait_survives_loops_without_signal_support() -> None:
    """验证事件循环不支持信号监听时仍能退回标准信号注册。"""
    loop = asyncio.get_running_loop()
    installed: list[int] = []

    def refuse(number: int, handler: object) -> None:
        """模拟不支持事件循环信号注册的环境。Args: number, handler。"""
        raise NotImplementedError

    def record(number: int, _handler: object) -> None:
        """记录被注册的信号编号。Args: number, _handler。"""
        installed.append(number)

    with (
        mock.patch.object(loop, "add_signal_handler", refuse),
        mock.patch.object(signal, "signal", record),
    ):
        waiting = asyncio.ensure_future(wait_for_termination())
        await asyncio.sleep(0)
        assert installed == [signal.SIGTERM, signal.SIGINT]
        waiting.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await waiting


async def test_termination_wait_returns_once_the_signal_arrives() -> None:
    """验证收到终止信号后等待函数会正常返回。"""
    loop = asyncio.get_running_loop()
    handlers: dict[int, object] = {}

    def refuse(number: int, handler: object) -> None:
        """模拟不支持事件循环信号注册的环境。Args: number, handler。"""
        raise NotImplementedError

    def record(number: int, handler: object) -> None:
        """保存信号对应的回调函数。Args: number, handler。"""
        handlers[number] = handler

    with (
        mock.patch.object(loop, "add_signal_handler", refuse),
        mock.patch.object(signal, "signal", record),
    ):
        waiting = asyncio.ensure_future(wait_for_termination())
        await asyncio.sleep(0)
        handle = handlers[signal.SIGTERM]
        assert callable(handle)
        handle(int(signal.SIGTERM), None)
        async with asyncio.timeout(1):
            await waiting


async def test_the_drain_timeout_bounds_the_whole_shutdown() -> None:
    """验证排空超时限制整个关停流程的总时长。"""
    log, make = recorder()

    async def hang() -> None:
        """模拟长时间阻塞的关停钩子。"""
        await asyncio.sleep(5)

    runner = LifespanRunner(
        hooks=(
            *(
                LifespanHook(
                    f"hang{order}", shutdown=hang, shutdown_order=order
                )
                for order in range(10, 60, 10)
            ),
            LifespanHook("lease", shutdown=make("lease"), shutdown_order=99),
        ),
        drain_timeout_s=0.2,
        drain_floor_s=0.01,
    )
    loop = asyncio.get_running_loop()
    started = loop.time()
    await runner.shutdown()
    assert loop.time() - started < 0.7
    assert log == ["lease"]


async def test_a_failed_startup_stops_the_components_already_started() -> None:
    """验证启动中途失败时仅回滚已成功启动的组件。"""
    log, make = recorder()

    async def explode() -> None:
        """模拟抛出异常的启动钩子。"""
        raise RuntimeError("cannot start")

    runner = LifespanRunner(
        hooks=(
            LifespanHook(
                "lease",
                startup=make("start:lease"),
                shutdown=make("stop:lease"),
                startup_order=10,
            ),
            LifespanHook(
                "check",
                startup=explode,
                shutdown=make("stop:check"),
                startup_order=20,
            ),
            LifespanHook(
                "late",
                startup=make("start:late"),
                shutdown=make("stop:late"),
                startup_order=30,
            ),
        )
    )
    with pytest.raises(RuntimeError):
        await runner.startup()
    assert log == ["start:lease", "stop:lease"]
    assert runner.gate.reason == "startup_failed"


async def test_expired_shared_deadline_still_grants_floor_to_async_hooks() -> (
    None
):
    """验证共享关停截止时间已过时仍为异步钩子保留保底执行窗口。"""
    completed: list[str] = []

    async def flush() -> None:
        """模拟短耗时的刷盘关停钩子。"""
        await asyncio.sleep(0.005)
        completed.append("flush")

    async def release() -> None:
        """模拟短耗时的释放关停钩子。"""
        await asyncio.sleep(0.005)
        completed.append("release")

    runner = LifespanRunner(
        hooks=(
            LifespanHook("flush", shutdown=flush, shutdown_order=10),
            LifespanHook("release", shutdown=release, shutdown_order=20),
        ),
        drain_timeout_s=20.0,
        drain_floor_s=0.05,
    )
    runner.shutdown_deadline_s = asyncio.get_running_loop().time() - 0.1
    await asyncio.wait_for(runner.shutdown(), 0.5)
    assert completed == ["flush", "release"]


async def test_startup_failure_runs_shutdown_only_hooks_once_in_order() -> None:
    """验证启动失败时仅声明关停的钩子也按序执行一次回滚。"""
    log, make = recorder()

    async def explode() -> None:
        """模拟启动阶段抛出异常的钩子。"""
        raise RuntimeError("publish_settings failed")

    runner = LifespanRunner(
        hooks=(
            LifespanHook(
                "early_pool",
                shutdown=make("stop:early_pool"),
                startup_order=5,
                shutdown_order=90,
            ),
            LifespanHook(
                "autostart",
                startup=make("start:autostart"),
                startup_order=20,
            ),
            LifespanHook(
                "broken",
                startup=explode,
                startup_order=35,
            ),
            LifespanHook(
                "instances",
                shutdown=make("stop:instances"),
                shutdown_order=5,
            ),
            LifespanHook(
                "database",
                shutdown=make("stop:database"),
                shutdown_order=99,
            ),
        )
    )
    with pytest.raises(RuntimeError, match="publish_settings failed"):
        await runner.startup()
    assert log == [
        "start:autostart",
        "stop:instances",
        "stop:early_pool",
        "stop:database",
    ]

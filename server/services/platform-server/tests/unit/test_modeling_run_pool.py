"""共享计算池的取消、故障恢复与执行时限。"""

import asyncio
from collections.abc import Callable
from concurrent.futures import Executor, Future
from concurrent.futures.process import BrokenProcessPool
from typing import Any

import pytest

from platform_server.apps.modeling.operators import OperatorError
from platform_server.apps.modeling.services.node_task import (
    NodePayload,
    NodeResult,
)
from platform_server.apps.modeling.services.run_pool import (
    NodePool,
    PooledRunner,
)


class PendingExecutor(Executor):
    """在 Executor 边界上显式完成 Future 的假件。"""

    def __init__(self) -> None:
        """初始化挂起任务状态。"""
        self.entered = asyncio.Event()
        self.pending: list[Future[Any]] = []
        self.closed = False

    def submit[Result](
        self, _fn: Callable[..., Result], /, *_args: Any, **_kwargs: Any
    ) -> Future[Result]:
        """登记并返回未完成的 Future。Args: _fn, _args, _kwargs。"""
        future: Future[Result] = Future()
        self.pending.append(future)
        self.entered.set()
        return future

    def shutdown(
        self, wait: bool = True, *, cancel_futures: bool = False
    ) -> None:
        """标记关闭并按需取消挂起任务。Args: wait, cancel_futures。"""
        del wait
        self.closed = True
        if cancel_futures:
            for future in self.pending:
                future.cancel()


def payload() -> NodePayload:
    """构造最小算子任务载荷。"""
    return NodePayload(
        operator="source",
        config={},
        inputs={},
        tz_offset_minutes=0,
        split_plan=None,
    )


async def test_cancelling_running_job_recycles_pool() -> None:
    """验证取消运行中任务会回收计算池。"""
    executor = PendingExecutor()
    pool = NodePool(factory=lambda: executor)
    task = asyncio.create_task(PooledRunner(pool, timeout_s=5).run(payload()))
    try:
        await asyncio.wait_for(executor.entered.wait(), timeout=5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert executor.closed
    finally:
        pool.shutdown()


async def test_cancelling_waiter_preserves_running_job() -> None:
    """验证取消等待中任务不影响运行中任务。"""
    executor = PendingExecutor()
    pool = NodePool(factory=lambda: executor)
    runner = PooledRunner(pool, timeout_s=5)
    running = asyncio.create_task(runner.run(payload()))
    waiting_started = asyncio.Event()

    async def wait_for_slot() -> NodeResult:
        """标记已进入等待并提交任务。"""
        waiting_started.set()
        return await runner.run(payload())

    try:
        await asyncio.wait_for(executor.entered.wait(), timeout=5)
        waiting = asyncio.create_task(wait_for_slot())
        await waiting_started.wait()
        waiting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiting
        assert not executor.closed
        assert len(executor.pending) == 1
        executor.pending[0].set_result(NodeResult(outputs={"ok": True}))
        assert (await running).outputs == {"ok": True}
    finally:
        running.cancel()
        await asyncio.gather(running, return_exceptions=True)
        pool.shutdown()


async def test_time_spent_waiting_for_the_slot_is_not_on_the_clock() -> None:
    """验证排队等待时间不计入任务执行超时。"""
    executor = PendingExecutor()
    pool = NodePool(factory=lambda: executor)
    running = asyncio.create_task(
        PooledRunner(pool, timeout_s=5).run(payload())
    )
    waiting = None
    try:
        await asyncio.wait_for(executor.entered.wait(), timeout=5)
        waiting = asyncio.create_task(
            PooledRunner(pool, timeout_s=0.05).run(payload())
        )
        await asyncio.sleep(0.1)
        assert not waiting.done()
        assert not executor.closed
        executor.entered.clear()
        executor.pending[0].set_result(NodeResult(outputs={"ok": True}))
        assert (await running).outputs == {"ok": True}
        await asyncio.wait_for(executor.entered.wait(), timeout=5)
        executor.pending[1].set_result(NodeResult(outputs={"next": True}))
        assert (await waiting).outputs == {"next": True}
    finally:
        running.cancel()
        if waiting is not None:
            waiting.cancel()
        await asyncio.gather(
            *(task for task in (running, waiting) if task is not None),
            return_exceptions=True,
        )
        pool.shutdown()


async def test_a_job_over_its_limit_recycles_the_pool() -> None:
    """验证任务超时会回收计算池。"""
    executor = PendingExecutor()
    pool = NodePool(factory=lambda: executor)
    try:
        with pytest.raises(TimeoutError):
            await PooledRunner(pool, timeout_s=0.01).run(payload())
        assert executor.closed
    finally:
        pool.shutdown()


@pytest.mark.parametrize(
    "error",
    [
        pytest.param(BrokenProcessPool("计算池损坏"), id="broken_pool"),
        pytest.param(
            OSError("exception: access violation reading 0x0000000000000000"),
            id="native_access_violation",
        ),
    ],
)
async def test_worker_fault_replaces_pool_before_next_job(
    error: Exception,
) -> None:
    """验证工作进程异常后会在下次任务前重建计算池。

    Args: error。
    """
    executors: list[PendingExecutor] = []

    def factory() -> PendingExecutor:
        """创建并记录新的执行器假件。"""
        executor = PendingExecutor()
        executors.append(executor)
        return executor

    pool = NodePool(factory=factory)
    runner = PooledRunner(pool, timeout_s=5)
    try:
        task = asyncio.create_task(runner.run(payload()))
        await asyncio.wait_for(executors[0].entered.wait(), timeout=5)
        executors[0].pending[0].set_exception(error)
        with pytest.raises(type(error)) as raised:
            await task
        assert raised.value is error
        assert executors[0].closed
        assert len(executors[0].pending) == 1
        assert len(executors) == 2

        next_task = asyncio.create_task(runner.run(payload()))
        await asyncio.wait_for(executors[1].entered.wait(), timeout=5)
        executors[1].pending[0].set_result(NodeResult(outputs={"ok": True}))
        assert (await next_task).outputs == {"ok": True}
    finally:
        pool.shutdown()


@pytest.mark.parametrize(
    "error",
    [
        OperatorError("算子输入无效"),
        TimeoutError("算子输入无效"),
        OSError("算子输入无效"),
    ],
)
async def test_a_completed_job_failure_leaves_its_executor_available(
    error: Exception,
) -> None:
    """验证普通任务异常不会导致计算池被回收。

    Args: error。
    """
    executor = PendingExecutor()
    pool = NodePool(factory=lambda: executor)
    runner = PooledRunner(pool, timeout_s=5)
    try:
        task = asyncio.create_task(runner.run(payload()))
        await asyncio.wait_for(executor.entered.wait(), timeout=5)
        executor.pending[0].set_exception(error)
        with pytest.raises(type(error), match="算子输入无效"):
            await task
        assert not executor.closed

        executor.entered.clear()
        next_task = asyncio.create_task(runner.run(payload()))
        await asyncio.wait_for(executor.entered.wait(), timeout=5)
        executor.pending[1].set_result(NodeResult(outputs={"next": True}))
        assert (await next_task).outputs == {"next": True}
    finally:
        pool.shutdown()

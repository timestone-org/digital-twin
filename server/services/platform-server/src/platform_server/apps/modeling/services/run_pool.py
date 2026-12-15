"""跑算子的进程池，以及它的超时与换池。

⚠ 用子进程是为了**资源隔离**，不是沙箱：不可信代码根本不进来
（docs/MODELING_DESIGN.md §9.3）。收益是 sklearn / numpy 的内存不在事件循环
那个进程里累积，且 BLAS 线程不与消费循环抢核——线程池救不了 GIL。
"""

import asyncio
from collections.abc import Callable
from concurrent.futures import Executor, ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass
from functools import partial

from lib.logging import get_logger
from platform_server.apps.modeling.services.node_task import (
    NodePayload,
    NodeResult,
    run_node_payload,
)

_logger = get_logger("platform.modeling.run_pool")


@dataclass
class _WorkerSlot:
    """单个可独立回收的子进程执行槽。"""

    executor: Executor


class NodePool:
    """算子用的进程池，支持多槽并发，超时或子进程故障后仅换掉故障槽。

    ⚠ `ProcessPoolExecutor` 没有公开的「杀掉在跑任务」的口：cancel 只对还没
    开跑的生效，`shutdown(cancel_futures=True)` 也一样。超时被掐断的算子会
    继续在子进程里烧 CPU。每个槽持有一份单工池，超时时只杀该槽不连累同池任务。
    """

    def __init__(
        self,
        factory: Callable[[], Executor] | None = None,
        *,
        max_workers: int = 1,
    ) -> None:
        self._factory = factory or (lambda: ProcessPoolExecutor(max_workers=1))
        self._size = max(1, max_workers)
        self._slots: list[_WorkerSlot] = [
            _WorkerSlot(self._factory()) for _ in range(self._size)
        ]
        self._available: asyncio.Queue[_WorkerSlot] = asyncio.Queue()
        for slot in self._slots:
            self._available.put_nowait(slot)

    async def run[Result](
        self, job: Callable[[], Result], *, timeout_s: float | None = None
    ) -> Result:
        """在独立执行槽运行纯计算，回收超时、被取消或发生故障的子进程。

        ⚠ 时限在拿到槽之后才起算，排队不算这一步超时。
        Args: job, timeout_s。
        """
        slot = await self._available.get()
        deadline = asyncio.timeout(timeout_s)
        try:
            async with deadline:
                return await asyncio.get_running_loop().run_in_executor(
                    slot.executor, job
                )
        except TimeoutError:
            if deadline.expired():
                self._recycle_slot(slot)
            raise
        except (BrokenProcessPool, asyncio.CancelledError):
            self._recycle_slot(slot)
            raise
        except OSError as error:
            # Windows ctypes 可把原生访问冲突作为普通异常送回，进程仍存活。
            if str(error).startswith("exception: access violation "):
                self._recycle_slot(slot)
                _logger.warning(
                    "modeling_native_access_violation",
                    "计算子进程发生原生内存访问冲突，已更换进程池",
                    error=error,
                )
            raise
        finally:
            self._available.put_nowait(slot)

    @property
    def executor(self) -> Executor:
        """当前主执行槽。"""
        return self._slots[0].executor

    def recycle(self) -> None:
        """杀掉旧池里的全部子进程并换新池。"""
        for slot in self._slots:
            self._recycle_slot(slot)

    def shutdown(self) -> None:
        """进程收摊时释放全部槽。"""
        for slot in self._slots:
            self._terminate(slot.executor)

    def _recycle_slot(self, slot: _WorkerSlot) -> None:
        old = slot.executor
        slot.executor = self._factory()
        self._terminate(old)

    @staticmethod
    def _terminate(executor: Executor) -> None:
        # ⚠ 先拍成列表再遍历：池坏掉时管理线程正在清这本字典，边清边遍历会抛
        # 「dictionary changed size」，而这一句正跑在异常出口上
        for process in list(getattr(executor, "_processes", {}).values()):
            process.kill()
        executor.shutdown(wait=False, cancel_futures=True)


class PooledRunner:
    """把算子交给进程池跑，并给它一个时限。

    ⚠ 掐断的只是**等待**，算子还在子进程里烧：所以超时后必须换槽，否则该槽
    被僵尸任务占着，下一个节点永远排不上。
    """

    def __init__(self, pool: NodePool, *, timeout_s: float) -> None:
        self._pool = pool
        self._timeout_s = timeout_s

    async def run(self, payload: NodePayload) -> NodeResult:
        """跑一个算子；超时抛 `TimeoutError` 并换槽。

        Args: payload。
        """
        return await self._pool.run(
            partial(run_node_payload, payload), timeout_s=self._timeout_s
        )

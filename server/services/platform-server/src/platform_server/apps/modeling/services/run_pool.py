"""提供算子计算执行的进程隔离调度与超时回收能力。"""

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
    """管理算子计算执行槽并负责超时或故障槽位的独立回收。"""

    def __init__(
        self,
        factory: Callable[[], Executor] | None = None,
        *,
        max_workers: int = 1,
    ) -> None:
        """初始化算子计算执行池。Args: factory, max_workers。"""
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
        """在独立执行槽运行计算任务并在超时或故障时回收槽位。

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
        """回收并重建全部执行槽。"""
        for slot in self._slots:
            self._recycle_slot(slot)

    def shutdown(self) -> None:
        """释放全部执行槽资源。"""
        for slot in self._slots:
            self._terminate(slot.executor)

    def _recycle_slot(self, slot: _WorkerSlot) -> None:
        """重建指定执行槽并终止旧执行器。Args: slot。"""
        old = slot.executor
        slot.executor = self._factory()
        self._terminate(old)

    @staticmethod
    def _terminate(executor: Executor) -> None:
        """终止执行器关联的工作进程并关闭执行器。Args: executor。"""
        for process in list(getattr(executor, "_processes", {}).values()):
            process.kill()
        executor.shutdown(wait=False, cancel_futures=True)


class PooledRunner:
    """按统一时限提交单个算子计算任务。"""

    def __init__(self, pool: NodePool, *, timeout_s: float) -> None:
        """初始化算子任务运行器。Args: pool, timeout_s。"""
        self._pool = pool
        self._timeout_s = timeout_s

    async def run(self, payload: NodePayload) -> NodeResult:
        """执行单个算子载荷并返回计算结果。Args: payload。"""
        return await self._pool.run(
            partial(run_node_payload, payload), timeout_s=self._timeout_s
        )

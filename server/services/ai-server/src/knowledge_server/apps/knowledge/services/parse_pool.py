"""提供支持异常重建与整池回收的文档解析执行器。"""

import multiprocessing
import threading
from collections.abc import Callable
from concurrent.futures import Executor, Future, ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool

from lib.logging import get_logger

_logger = get_logger("knowledge.parse_pool")

_START_METHOD = "spawn"  # 解析子进程启动方式


def _fresh() -> ProcessPoolExecutor:
    """创建新的文档解析进程池。"""
    return ProcessPoolExecutor(
        max_workers=1, mp_context=multiprocessing.get_context(_START_METHOD)
    )


class RecyclingPool(Executor):
    """支持异常重建与整池回收的文档解析执行器。"""

    def __init__(self) -> None:
        """初始化文档解析执行器。"""
        self._lock = threading.Lock()
        self._inner = _fresh()

    def submit[**P, T](
        self, fn: Callable[P, T], /, *args: P.args, **kwargs: P.kwargs
    ) -> Future[T]:
        """提交任务至当前解析执行器执行。Args: fn, args, kwargs。"""
        with self._lock:
            try:
                return self._inner.submit(fn, *args, **kwargs)
            except BrokenProcessPool:
                old, self._inner = self._inner, _fresh()
                old.shutdown(wait=False, cancel_futures=True)
                _logger.warning(
                    "knowledge_parse_pool_rebuilt",
                    "解析进程池已损坏，已自动重建后重试提交",
                )
                return self._inner.submit(fn, *args, **kwargs)

    def recycle(self) -> None:
        """回收并重建当前文档解析执行器。"""
        with self._lock:
            stale = multiprocessing.active_children()
            old, self._inner = self._inner, _fresh()
        old.shutdown(wait=False, cancel_futures=True)
        for one in stale:
            one.kill()
        _logger.warning(
            "knowledge_parse_pool_recycled",
            "解析超时，已换新进程池",
            killed=len(stale),
        )

    def close(self) -> None:
        """关闭当前解析执行器并取消待执行任务。"""
        with self._lock:
            self._inner.shutdown(wait=False, cancel_futures=True)

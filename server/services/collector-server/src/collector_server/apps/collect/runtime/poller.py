"""提供面向单个数据源的周期性点位轮询循环。"""

import asyncio
import contextlib
import math
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field

from collector_server.apps.collect.drivers.base import (
    Driver,
    Sample,
    ValueSink,
)
from collector_server.clock import utc_now_ms
from lib.logging import get_logger

_logger = get_logger("collect.poller")

MIN_POLL_INTERVAL_MS = 50  # 轮询周期下限（毫秒）


@dataclass(frozen=True)
class PollOptions:
    """定义轮询点位集合与周期配置。"""

    point_codes: tuple[str, ...]
    interval_ms: int
    point_period_ms: Mapping[str, int] = field(default_factory=dict[str, int])


class PollLoop:
    """管理单个数据源的周期性轮询读取。"""

    def __init__(
        self,
        *,
        driver: Driver,
        sink: ValueSink,
        options: PollOptions,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """初始化轮询循环及其周期配置。

        Args: driver, sink, options, clock。
        """
        self._driver = driver
        self._sink = sink
        self._codes = options.point_codes
        self._interval_s = max(options.interval_ms, MIN_POLL_INTERVAL_MS) / 1000
        self._period_s = {
            code: max(
                self._interval_s,
                options.point_period_ms.get(code, options.interval_ms) / 1000,
            )
            for code in self._codes
        }
        self._clock = clock
        self._stopped = asyncio.Event()

    async def run(self) -> None:
        """持续执行轮询直至被停止。"""
        deadlines = dict.fromkeys(self._codes, self._clock())
        while not self._stopped.is_set():
            now = self._clock()
            due = tuple(code for code in self._codes if deadlines[code] <= now)
            if due:
                deferred = await self._read(due)
                completed = self._clock()
                for code in due:
                    period_s = (
                        self._interval_s
                        if code in deferred
                        else self._period_s[code]
                    )
                    deadlines[code] = next_deadline(
                        deadlines[code], period_s, completed
                    )
            if not deadlines:
                wait_s = self._interval_s
            else:
                wait_s = max(0.0, min(deadlines.values()) - self._clock())
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._stopped.wait(), timeout=wait_s)

    def stop(self) -> None:
        """请求停止轮询循环。"""
        self._stopped.set()

    async def tick(self) -> None:
        """执行一轮全量点位读取并投递读数。"""
        await self._read(self._codes)

    async def _read(self, codes: Sequence[str]) -> frozenset[str]:
        """批量读取指定点位并处理结果对齐与异常。

        Args: codes。
        """
        if not codes:
            return frozenset()
        try:
            samples = await self._driver.read_many(codes)
        except Exception as error:
            _logger.warning(
                "poll_read_failed",
                "轮询读取失败，本轮跳过",
                point_count=len(codes),
                error_type=type(error).__name__,
            )
            failed_at = utc_now_ms()
            for code in codes:
                self._sink(code, None, failed_at, "bad")
            return frozenset()
        if len(samples) != len(codes):
            _logger.error(
                "poll_result_misaligned",
                "驱动返回的读数数量与请求不一致，本轮整批丢弃",
                requested_count=len(codes),
                sample_count=len(samples),
            )
            failed_at = utc_now_ms()
            for code in codes:
                self._sink(code, None, failed_at, "bad")
            return frozenset()
        return self._feed(codes, samples)

    def _feed(
        self, codes: Sequence[str], samples: Sequence[Sample | None]
    ) -> frozenset[str]:
        """将对齐后的读数投递给输出回调，返回需顺延的点位编码集合。

        Args: codes, samples。
        """
        deferred: list[str] = []
        for code, sample in zip(codes, samples, strict=True):
            if sample is None:
                deferred.append(code)
                continue
            value, ts_ms, quality = sample
            self._sink(code, value, ts_ms, quality)
        return frozenset(deferred)


def next_deadline(
    previous_s: float, period_s: float, completed_s: float
) -> float:
    """计算跳过已错过时隙后的下一次轮询截止时刻。

    Args: previous_s, period_s, completed_s。
    """
    missed = max(1, math.floor((completed_s - previous_s) / period_s) + 1)
    return previous_s + missed * period_s

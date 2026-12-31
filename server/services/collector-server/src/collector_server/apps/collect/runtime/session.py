"""管理单个数据源的连接、取数、心跳、退避与拆解生命周期。"""

import asyncio
import contextlib
import secrets
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from typing import Protocol
from uuid import UUID

from collector_server.apps.collect.drivers.base import (
    Driver,
    DriverTimeouts,
    PointSpec,
    ValueSink,
)
from collector_server.apps.collect.errors import CollectError, NoReadablePoints
from collector_server.apps.collect.plan.adapt import specs_of
from collector_server.apps.collect.runtime.poller import PollLoop, PollOptions
from collectwire import (
    READ_MODE_SUBSCRIBE,
    STATE_CONNECTING,
    STATE_OFFLINE,
    STATE_ONLINE,
    PlanSource,
)
from lib.logging import get_logger
from timeseries import Quality

_logger = get_logger("collect.session")

BASE_BACKOFF_S = 1.0  # 退避重试初始秒数
MAX_DOUBLINGS = 6  # 退避指数倍增上限次方
JITTER_STEPS = 1000  # 抖动系数采样步数


@dataclass(frozen=True)
class SourceStatus:
    """表示单个数据源当前的运行状态快照。"""

    source_id: UUID
    state: str
    point_count: int
    error_category: str | None = None
    error_detail: str | None = None


class StatusReporter(Protocol):
    """定义数据源运行状态上报接口。"""

    async def report(self, status: SourceStatus) -> None:
        """上报一次数据源运行状态。

        Args: status。
        """
        ...


@dataclass(frozen=True)
class SessionOptions:
    """定义数据源会话的时间与超时配置。"""

    heartbeat_interval_s: float
    max_backoff_s: float
    timeouts: DriverTimeouts = field(default_factory=DriverTimeouts)


def jitter() -> float:
    """生成 0 到 1 之间的随机抖动系数。"""
    return secrets.randbelow(JITTER_STEPS) / JITTER_STEPS


def backoff_delay_s(attempt: int, *, max_s: float, ratio: float) -> float:
    """计算指定失败次数的带抖动退避等待秒数。

    Args: attempt, max_s, ratio（0 至 1 抖动系数）。
    """
    step = BASE_BACKOFF_S * (2 ** min(attempt, MAX_DOUBLINGS))
    return min(step, max_s) * (0.5 + 0.5 * ratio)


class SourceSession:
    """维护单个数据源的运行会话。"""

    def __init__(
        self,
        *,
        source: PlanSource,
        driver: Driver,
        sink: ValueSink,
        options: SessionOptions,
        reporter: StatusReporter,
    ) -> None:
        """初始化数据源会话配置与运行状态。

        Args: source, driver, sink, options, reporter。
        """
        self._source = source
        self._driver = driver
        self._sink = sink
        self._options = options
        self._reporter = reporter
        self._stopped = asyncio.Event()
        self._retry_now = asyncio.Event()
        self._watch_wakeup = asyncio.Event()
        self._pending_failure: Exception | None = None
        self._is_watching = False
        self._subscribed: dict[str, PointSpec] = {}
        self._attaching: set[str] = set()
        self._invalidate_point: Callable[[str], None] | None = None
        self._attach_lock = asyncio.Lock()
        self._poller: PollLoop | None = None
        self._poll_task: asyncio.Task[None] | None = None
        self._poll_generation = 0
        self._is_online = False
        self._loaded_count = 0

    @property
    def source_id(self) -> UUID:
        """返回本会话对应的数据源标识。"""
        return self._source.source_id

    @property
    def driver(self) -> Driver:
        """返回当前会话持有的协议驱动。"""
        return self._driver

    @property
    def is_online(self) -> bool:
        """返回会话当前是否处于在线状态。"""
        return self._is_online

    @property
    def is_subscribing(self) -> bool:
        """返回会话当前是否在线且采用订阅模式取数。"""
        return self._is_online and self._wants_subscribe()

    async def run(self) -> None:
        """运行会话主循环并在断线后按退避策略重连，直至被停止。"""
        attempt = 0
        while not self._stopped.is_set():
            delay_s = 0.0
            self._retry_now.clear()
            self._watch_wakeup.clear()
            self._pending_failure = None
            try:
                await self._open()
                attempt = 0
                await self._watch()
            except Exception as error:
                self._is_online = False
                if not self._stopped.is_set():
                    attempt += 1
                    delay_s = await self._on_failure(error, attempt)
            await self._close()
            if self._stopped.is_set():
                return
            if await self._pause_backoff(delay_s):
                attempt = 0

    async def stop(self) -> None:
        """停止会话并拆除底层连接。"""
        self.revoke()
        await self._close()

    async def report_stopped(self) -> None:
        """在会话拆除后补报离线运行状态。"""
        await self._reporter.report(self._status(STATE_OFFLINE))

    def revoke(self) -> None:
        """撤销会话的读数输出与驱动请求资格。"""
        self._stopped.set()
        self._poll_generation += 1
        self._is_online = False
        self._driver.revoke()

    def bind_point_invalidation(
        self, invalidate: Callable[[str], None]
    ) -> None:
        """绑定点位失效通知回调。

        Args: invalidate。
        """
        self._invalidate_point = invalidate

    def invalidate_points(self, point_codes: Iterable[str]) -> None:
        """触发指定点位集合的旧读数失效处理。

        Args: point_codes。
        """
        invalidate = self._invalidate_point
        if invalidate is not None and not self._stopped.is_set():
            for code in point_codes:
                invalidate(code)

    async def apply(self, source: PlanSource) -> None:
        """在不重连的前提下应用数据源点位配置变更。

        Args: source。
        """
        async with self._attach_lock:
            is_empty_teardown = await self._retarget(source)
        if is_empty_teardown:
            if not self._is_watching:
                pending = self._pending_failure
                self._pending_failure = None
                await self._close()
                if pending is not None and not self._stopped.is_set():
                    await self._on_failure(pending, 1)
            return
        if self._is_online:
            await self._reporter.report(self._status(STATE_ONLINE))
        elif not self._stopped.is_set():
            self._retry_now.set()

    async def _retarget(self, source: PlanSource) -> bool:
        """更新点位目标配置并对齐取数挂载，返回是否因空源需退场。

        Args: source。
        """
        was_polling = self._is_online and not self._wants_subscribe()
        wanted = {spec.point_code: spec for spec in specs_of(source)}
        self.invalidate_points(
            spec.point_code
            for spec in specs_of(self._source)
            if wanted.get(spec.point_code) != spec
        )
        removed = [
            code
            for code, spec in self._subscribed.items()
            if wanted.get(code) != spec
        ]
        self._source = source
        for code in removed:
            del self._subscribed[code]
        if was_polling:
            self._poll_generation += 1
            await self._stop_polling()
        if removed:
            await self._driver.unsubscribe(removed)
        return await self._attach()

    async def _open(self) -> None:
        """建立数据源连接并启动取数挂载。"""
        await self._reporter.report(self._status(STATE_CONNECTING))
        if self._stopped.is_set():
            return
        opened_source = self._source
        opened_specs = specs_of(opened_source)
        self._loaded_count = self._driver.load_points(opened_specs)
        is_empty_allowed = (
            self._driver.capabilities.is_empty_source_connection_supported
        )
        if self._loaded_count == 0 and not is_empty_allowed:
            raise NoReadablePoints("这个数据源没有可读取的有效点位")
        await self._driver.connect()
        if self._stopped.is_set():
            return
        self._is_online = True
        async with self._attach_lock:
            await self._attach(preloaded=(opened_source, opened_specs))
        if self._is_online and not self._stopped.is_set():
            await self._reporter.report(self._status(STATE_ONLINE))

    async def _attach(
        self,
        *,
        preloaded: tuple[PlanSource, Sequence[PointSpec]] | None = None,
    ) -> bool:
        """按驱动能力与配置挂载订阅或轮询，返回是否因空源需退场。

        Args: preloaded。
        """
        if not self._is_online or self._stopped.is_set():
            return False
        if preloaded is not None and preloaded[0] is self._source:
            specs = preloaded[1]
        else:
            specs = specs_of(self._source)
            self._loaded_count = self._driver.load_points(specs)
            is_empty_allowed = (
                self._driver.capabilities.is_empty_source_connection_supported
            )
            if self._loaded_count == 0 and not is_empty_allowed:
                self._is_online = False
                self._pending_failure = NoReadablePoints(
                    "这个数据源没有可读取的有效点位"
                )
                self._watch_wakeup.set()
                return True
        if self._wants_subscribe():
            await self._subscribe(
                [
                    spec
                    for spec in specs
                    if spec.point_code not in self._subscribed
                ]
            )
            return False
        await self._start_polling()
        return False

    def _wants_subscribe(self) -> bool:
        """判断当前会话是否应使用订阅模式取数。"""
        return (
            self._driver.capabilities.is_subscribe_supported
            and self._source.read_mode == READ_MODE_SUBSCRIBE
        )

    async def _subscribe(self, specs: Sequence[PointSpec]) -> None:
        """订阅指定点位并记录被拒绝的点位。

        Args: specs。
        """
        if not specs:
            return
        self._attaching.update(spec.point_code for spec in specs)
        try:
            result = await self._driver.subscribe(specs, self._revocable_sink)
        finally:
            self._attaching.clear()
        if not self._is_online or self._stopped.is_set():
            return
        accepted = set(result.accepted)
        self._subscribed.update(
            (spec.point_code, spec)
            for spec in specs
            if spec.point_code in accepted
        )
        self.invalidate_points(
            refused.point_code for refused in result.rejected
        )
        for refused in result.rejected:
            _logger.error(
                "point_rejected",
                "点位订阅被现场拒绝，检查寻址串",
                source_id=str(self.source_id),
                point_code=refused.point_code,
                detail=refused.detail,
            )

    def _revocable_sink(
        self, point_code: str, value: object, ts_ms: int, quality: Quality
    ) -> None:
        """过滤已撤销或未挂载点位的订阅读数回调。

        Args: point_code, value, ts_ms, quality。
        """
        if self._is_online and (
            point_code in self._subscribed or point_code in self._attaching
        ):
            self._sink(point_code, value, ts_ms, quality)

    async def _start_polling(self) -> None:
        """启动当前数据源的轮询取数循环。"""
        generation = self._poll_generation

        def current_sink(
            point_code: str, value: object, ts_ms: int, quality: Quality
        ) -> None:
            """转发当前代次且仍在线会话的轮询读数。

            Args: point_code, value, ts_ms, quality。
            """
            if generation == self._poll_generation and self._is_online:
                self._sink(point_code, value, ts_ms, quality)

        self._poller = PollLoop(
            driver=self._driver,
            sink=current_sink,
            options=PollOptions(
                point_codes=tuple(
                    point.point_code for point in self._source.points
                ),
                interval_ms=max(
                    self._source.poll_interval_ms,
                    self._driver.capabilities.minimum_poll_interval_ms,
                ),
                point_period_ms={
                    point.point_code: point.sampling_interval_ms
                    for point in self._source.points
                },
            ),
        )
        self._poll_task = asyncio.create_task(self._poller.run())

    async def _stop_polling(self) -> None:
        """停止轮询循环并等待其结束。"""
        poller, self._poller = self._poller, None
        task, self._poll_task = self._poll_task, None
        if poller is not None:
            poller.stop()
        if task is not None:
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def _watch(self) -> None:
        """周期性执行连接健康检查并在失败时触发重连。"""
        self._is_watching = True
        try:
            while not self._stopped.is_set():
                if self._pending_failure is not None:
                    error, self._pending_failure = self._pending_failure, None
                    raise error
                await _wait_events(
                    (self._stopped, self._watch_wakeup),
                    self._options.heartbeat_interval_s,
                )
                if self._stopped.is_set():
                    return
                if self._pending_failure is not None:
                    error, self._pending_failure = self._pending_failure, None
                    raise error
                self._watch_wakeup.clear()
                await self._driver.healthcheck()
        finally:
            self._is_watching = False

    async def _on_failure(self, error: BaseException, attempt: int) -> float:
        """记录会话失败并上报离线状态，返回下次重连等待秒数。

        Args: error, attempt。
        """
        category = self._driver.classify_error(error)
        _logger.error(
            "source_session_failed",
            "数据源会话断开",
            source_id=str(self.source_id),
            error_category=category,
            error_type=type(error).__name__,
            attempt=attempt,
        )
        detail = _detail_of(error)
        await self._reporter.report(
            self._status(
                STATE_OFFLINE, error_category=category, error_detail=detail
            )
        )
        if category == "transient":
            return backoff_delay_s(
                attempt, max_s=self._options.max_backoff_s, ratio=jitter()
            )
        return self._options.max_backoff_s

    async def _close(self) -> None:
        """停止取数并断开底层连接，清理已订阅状态。"""
        self._poll_generation += 1
        self._is_online = False
        await self._stop_polling()
        try:
            await self._driver.disconnect()
        finally:
            async with self._attach_lock:
                self._subscribed.clear()

    async def _pause_backoff(self, delay_s: float) -> bool:
        """执行退避等待，若被点位变更提前唤醒则返回 True。

        Args: delay_s。
        """
        if self._retry_now.is_set():
            self._retry_now.clear()
            return True
        await _wait_events((self._stopped, self._retry_now), delay_s)
        if self._retry_now.is_set():
            self._retry_now.clear()
            return True
        return False

    def _status(
        self,
        state: str,
        *,
        error_category: str | None = None,
        error_detail: str | None = None,
    ) -> SourceStatus:
        """构造当前会话的运行状态上报对象。

        Args: state, error_category, error_detail。
        """
        return SourceStatus(
            source_id=self.source_id,
            state=state,
            point_count=self._attached_count() if state == STATE_ONLINE else 0,
            error_category=error_category,
            error_detail=error_detail,
        )

    def _attached_count(self) -> int:
        """返回当前实际挂载取数的点位数量。"""
        if self._wants_subscribe():
            return len(self._subscribed)
        return self._loaded_count


def _detail_of(error: BaseException) -> str:
    """提取可对外展示的错误原因摘要。

    Args: error。
    """
    message = str(error)
    if isinstance(error, CollectError) and message:
        return message
    return type(error).__name__


async def _wait_events(
    events: Sequence[asyncio.Event], timeout_s: float
) -> None:
    """等待任一事件触发或到达超时时间。

    Args: events, timeout_s。
    """
    if timeout_s <= 0 or any(event.is_set() for event in events):
        return
    waiters = [asyncio.create_task(event.wait()) for event in events]
    try:
        await asyncio.wait(
            waiters, timeout=timeout_s, return_when=asyncio.FIRST_COMPLETED
        )
    finally:
        for waiter in waiters:
            if not waiter.done():
                waiter.cancel()
        await asyncio.gather(*waiters, return_exceptions=True)

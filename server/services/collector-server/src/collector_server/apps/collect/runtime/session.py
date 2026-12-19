"""单个数据源的一生：连 → 订阅或轮询 → 心跳 → 退避 → 拆。

⚠ 重试只在这一层：驱动与命令总线都不再重试，逐层重试会相乘成雪崩
（runtime-resilience §4.2）。
"""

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

# 首次退避的基数，之后指数增长到上限
BASE_BACKOFF_S = 1.0
# 指数的封顶次方，防止 2**attempt 溢出成天文数字
MAX_DOUBLINGS = 6
# 抖动的分辨率：千分之一
JITTER_STEPS = 1000


@dataclass(frozen=True)
class SourceStatus:
    """一个数据源此刻的运行态，报给 `collect` schema 供 platform 只读。"""

    source_id: UUID
    state: str
    point_count: int
    error_category: str | None = None
    error_detail: str | None = None


class StatusReporter(Protocol):
    """运行态出口。真实现写库，测试用进程内假件。"""

    async def report(self, status: SourceStatus) -> None: ...


@dataclass(frozen=True)
class SessionOptions:
    """一条会话的时间预算。"""

    heartbeat_interval_s: float
    max_backoff_s: float
    timeouts: DriverTimeouts = field(default_factory=DriverTimeouts)


def jitter() -> float:
    """0 到 1 之间的抖动系数。

    ⚠ 用 `secrets` 而不是 `random`：这里不需要密码学强度，但仓规的 lint 把
    `random` 判为可疑来源，而为它开豁免不如直接用一个同样廉价的接口。
    """
    return secrets.randbelow(JITTER_STEPS) / JITTER_STEPS


def backoff_delay_s(attempt: int, *, max_s: float, ratio: float) -> float:
    """第 n 次失败后要等多久。

    ⚠ 必须带抖动：没有抖动的退避会让所有副本在同一刻一起重连，把刚缓过来的
    现场设备再打死一次（runtime-resilience §4.1）。

    Args: attempt, max_s, ratio（0–1 的抖动系数）。
    """
    step = BASE_BACKOFF_S * (2 ** min(attempt, MAX_DOUBLINGS))
    return min(step, max_s) * (0.5 + 0.5 * ratio)


class SourceSession:
    """一个数据源的会话。supervisor 按计划各起一条。"""

    def __init__(
        self,
        *,
        source: PlanSource,
        driver: Driver,
        sink: ValueSink,
        options: SessionOptions,
        reporter: StatusReporter,
    ) -> None:
        """按计划里的数据源初始化，构造时不做任何 IO。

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
        # 串行点位挂载：`_subscribed` 要等 subscribe 返回才更新，并发就会重订
        self._attach_lock = asyncio.Lock()
        self._poller: PollLoop | None = None
        # ⚠ 强引用：事件循环只持有任务的弱引用，丢了引用的任务可能随时消失
        self._poll_task: asyncio.Task[None] | None = None
        self._poll_generation = 0
        self._is_online = False
        self._loaded_count = 0

    @property
    def source_id(self) -> UUID:
        """本会话服务的数据源。"""
        return self._source.source_id

    @property
    def driver(self) -> Driver:
        """活着的驱动。命令总线要靠它执行浏览与读写。"""
        return self._driver

    @property
    def is_online(self) -> bool:
        """此刻是否连着。"""
        return self._is_online

    @property
    def is_subscribing(self) -> bool:
        """此刻是否连着且靠订阅取数。归档心跳只补这一类数据源的点位。"""
        return self._is_online and self._wants_subscribe()

    async def run(self) -> None:
        """跑到被叫停为止：断了就退避重连。

        ⚠ 开头不许 `clear()`：`create_task` 之后这个任务不一定已经跑起来，
        叫停要是落在这之前就会被抹掉，于是会话一直重连下去，而 supervisor
        正等着它退出——拆不掉的会话会把现场设备的会话上限占死。
        """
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
        """叫停并拆掉会话。"""
        self.revoke()
        await self._close()

    async def report_stopped(self) -> None:
        """会话拆完后补报一次离线，免得运行态一直停在拆之前的 online。

        ⚠ 只能由仍持有租约的一方调：丢主之后那一行归新 leader 写。
        """
        await self._reporter.report(self._status(STATE_OFFLINE))

    def revoke(self) -> None:
        """租约失效时同步撤销读数出口与驱动发请求的权利。"""
        self._stopped.set()
        self._poll_generation += 1
        self._is_online = False
        revoke = getattr(self._driver, "revoke", None)
        if callable(revoke):
            revoke()

    def bind_point_invalidation(
        self, invalidate: Callable[[str], None]
    ) -> None:
        """挂接快照与归档的点位失效处理。Args: invalidate。"""
        self._invalidate_point = invalidate

    def invalidate_points(self, point_codes: Iterable[str]) -> None:
        """在采样配置更换前使旧读数失效。Args: point_codes。"""
        invalidate = self._invalidate_point
        if invalidate is not None and not self._stopped.is_set():
            for code in point_codes:
                invalidate(code)

    async def apply(self, source: PlanSource) -> None:
        """点位变了：退掉不要的、订上新增的，**不重连**。

        ⚠ 只改点位却重连，会在每次配置保存时把整台设备的采集断一次。
        连接参数变了由 supervisor 判定并整条重建。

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
            # ⚠ 这一次补报不能省：运行态只在建连那一刻写过一次，而点位往往是
            # 之后才导进来的。不补，那一行就永远停在建连时的点位数，界面报
            # 「全都没订上」，而现场其实一直在推值——一个不报错的假故障
            await self._reporter.report(self._status(STATE_ONLINE))
        elif not self._stopped.is_set():
            # ⚠ 离线退避中的数据源新增或修正了点位，立刻唤醒重试而不是死等满退避
            self._retry_now.set()

    async def _retarget(self, source: PlanSource) -> bool:
        """换上新计划并对齐挂载，返回是否空源退场；调用方持有 `_attach_lock`。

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
        # 先摘掉采样资格，挡住等退订回应时仍到达的旧通知。
        for code in removed:
            del self._subscribed[code]
        if was_polling:
            self._poll_generation += 1
            await self._stop_polling()
        if removed:
            await self._driver.unsubscribe(removed)
        return await self._attach()

    async def _open(self) -> None:
        """建连并挂上取数。"""
        await self._reporter.report(self._status(STATE_CONNECTING))
        if self._stopped.is_set():
            return
        self._loaded_count = self._driver.load_points(specs_of(self._source))
        is_empty_allowed = (
            self._driver.capabilities.is_empty_source_connection_supported
        )
        if self._loaded_count == 0 and not is_empty_allowed:
            raise NoReadablePoints("这个数据源没有可读取的有效点位")
        await self._driver.connect()
        if self._stopped.is_set():
            # ⚠ 叫停落在握手途中：此刻 `_close` 已经跑过，回到 run 再拆一次
            return
        self._is_online = True
        async with self._attach_lock:
            await self._attach()
        if self._is_online and not self._stopped.is_set():
            await self._reporter.report(self._status(STATE_ONLINE))

    async def _attach(self) -> bool:
        """按能力与配置选订阅还是轮询，调用方持有 `_attach_lock`。

        ⚠ 驱动不支持订阅时**自动降级为轮询**，降级方向是显式的：宁可多问
        几次，也不要静默变成一个不产值的会话（COLLECT_DESIGN.md §4.1）。
        ⚠ 在线状态要在拿到锁之后再判：排队期间会话可能已被撤销。
        返回 True 表示在线点位已清空且驱动不允许空源连接，须退场断连。
        """
        if not self._is_online or self._stopped.is_set():
            return False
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
        """这条会话该走订阅吗。"""
        return (
            self._driver.capabilities.is_subscribe_supported
            and self._source.read_mode == READ_MODE_SUBSCRIBE
        )

    async def _subscribe(self, specs: Sequence[PointSpec]) -> None:
        """订阅新增的点位，被拒的逐条记日志。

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
        """订阅取数的读数出口，撤销后不再放行。

        Args: point_code, value, ts_ms, quality。
        """
        if self._is_online and (
            point_code in self._subscribed or point_code in self._attaching
        ):
            self._sink(point_code, value, ts_ms, quality)

    async def _start_polling(self) -> None:
        """起轮询循环。"""
        generation = self._poll_generation

        def current_sink(
            point_code: str, value: object, ts_ms: int, quality: Quality
        ) -> None:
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
        """停轮询循环并等它退出。"""
        poller, self._poller = self._poller, None
        task, self._poll_task = self._poll_task, None
        if poller is not None:
            poller.stop()
        if task is not None:
            with contextlib.suppress(asyncio.CancelledError):
                await task

    async def _watch(self) -> None:
        """心跳循环：探不到就抛，交给 `run` 去重连。"""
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
        """记一次失败并算出该等多久。

        ⚠ config / auth 类的错误直接等到上限：寻址串写错或凭据不对，重连一
        万次也是同一个结果，密集重连只会白白占满现场设备的会话上限。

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
        """拆掉取数与连接。

        ⚠ 先断连再等锁：在途订阅要靠断连尽快失败，反过来会等它把整批订完。
        清挂载必须排在它之后，否则它返回时写回的点位在重连后被当成已订而跳过。
        """
        self._poll_generation += 1
        self._is_online = False
        await self._stop_polling()
        try:
            await self._driver.disconnect()
        finally:
            async with self._attach_lock:
                self._subscribed.clear()

    async def _pause(self, delay_s: float) -> None:
        """等一段时间，被叫停就提前醒。

        Args: delay_s。
        """
        await _wait_events((self._stopped,), delay_s)

    async def _pause_backoff(self, delay_s: float) -> bool:
        """退避等待；被点位变更提前唤醒时返回 True。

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
        """按此刻真实的挂载造一条运行态。

        ⚠ 只有 online 才可能挂着东西：connecting 与 offline 一律报 0，否则
        断线期间界面会显示「点位全都还订着」。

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
        """此刻真的在取数的点位数。

        ⚠ 报的是「挂上了几个」而不是「配了几个」：寻址串写错的点位留在计划里
        却一个值都不产，把它们算进去等于把故障算成正常，而界面正是靠这个数与
        配置数的差额说出「几个没订上」（platform 的 SourceRuntimeOut 口径）。
        轮询没有「被拒」这回事——读不到的点位每轮回一个 bad 质量的样本，仍然
        在取数，故轮询报的就是在读的那些。
        """
        if self._wants_subscribe():
            return len(self._subscribed)
        return self._loaded_count


def _detail_of(error: BaseException) -> str:
    """运行态里给人看的那句原因。

    ⚠ 只有本服务自己的领域异常报原文——原文是写给人看的；第三方异常的原文
    可能带现场地址等细节，只报类名。

    Args: error。
    """
    message = str(error)
    if isinstance(error, CollectError) and message:
        return message
    return type(error).__name__


async def _wait_events(
    events: Sequence[asyncio.Event], timeout_s: float
) -> None:
    """等待任一事件触发或超时，确保收尾无悬挂等待任务。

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

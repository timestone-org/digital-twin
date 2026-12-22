"""实时发布角色进程装配、发布循环与关停编排。"""

import asyncio
import contextlib
from collections.abc import Awaitable, Callable
from contextvars import Token
from dataclasses import dataclass, replace

from lib.lifespan import wait_for_termination
from lib.logging import (
    LogContext,
    bind_log_context,
    configure_logging,
    get_logger,
    reset_log_context,
)
from lib.utils.ids import uuid7
from platform_server.apps.collect.services.live_plan import (
    DatabaseLivePlanSource,
)
from platform_server.apps.collect.services.live_publisher import (
    LiveOptions,
    SourceLivePublisher,
)
from platform_server.apps.collect.services.state_source import SourceStateSource
from platform_server.apps.collect.services.topic_reconcile import (
    CollectTopicReconciler,
    DatabaseSourceIndex,
)
from platform_server.apps.dashboard.services import TopicReconciler
from platform_server.apps.dashboard.services.public_grants import (
    DatabasePublishedIndex,
    PublicGrantReconciler,
)
from platform_server.apps.dashboard.services.publish_plan import (
    DatabaseDashboardIndex,
    DatabasePlanSource,
)
from platform_server.apps.dashboard.services.publish_service import (
    DashboardPublisher,
    PublishOptions,
)
from platform_server.apps.dataset.services.dirty_feed import DatasetDirtyFeed
from platform_server.apps.dataset.services.live_publisher import (
    DatabaseDatasetLookup,
    DatasetEventPublisher,
)
from platform_server.apps.dataset.services.sessions import PairedSessions
from platform_server.apps.dataset.services.topic_reconcile import (
    DatabaseTableIndex,
    DatasetTopicReconciler,
)
from platform_server.apps.dataset.services.watchers import DatasetWatchers
from platform_server.apps.runtime_params.services import param_service
from platform_server.container import Container, build_container
from platform_server.lease import Lease
from platform_server.publish_knobs import PublishKnobs, read_knobs
from platform_server.settings import Settings

_logger = get_logger("platform.publisher")

MS_PER_S = 1000  # 秒到毫秒换算系数
_TRACE_ID_LENGTH = 32  # trace_id 十六进制长度
_SPAN_ID_LENGTH = 16  # span_id 十六进制长度

Wait = Callable[[], Awaitable[None]]

_TICK_BUDGET_SHARE = 0.8  # 单拍预算占租约 TTL 比例


@dataclass(frozen=True)
class LoopOptions:
    """发布循环节拍与单拍预算配置。"""

    window_s: float
    reconcile_interval_s: float
    lease_ttl_s: float | None = None

    def tick_budget_s(self) -> float | None:
        """计算单拍允许执行的最长秒数。"""
        if self.lease_ttl_s is None:
            return None
        return max(
            self.lease_ttl_s * _TICK_BUDGET_SHARE - self.window_s,
            self.lease_ttl_s * (1 - _TICK_BUDGET_SHARE),
        )


ReadKnobs = Callable[[], Awaitable[PublishKnobs]]


def _no_resize(max_items: int) -> None:
    """不支持动态分片的链路空操作。Args: max_items。"""
    del max_items


@dataclass(frozen=True)
class Lane:
    """单条推送链路的对账、发布与重置契约。"""

    name: str
    reconcile: Callable[[], Awaitable[object]]
    tick: Callable[[], Awaitable[None]]
    forget_all: Callable[[], None]
    resize: Callable[[int], None] = _no_resize


class PublisherRuntime:
    """单活实时发布循环运行时。"""

    def __init__(
        self,
        *,
        lease: Lease,
        lanes: tuple[Lane, ...],
        options: LoopOptions,
        read_knobs: ReadKnobs | None = None,
        before_lanes: Callable[[], Awaitable[object]] | None = None,
    ) -> None:
        """初始化发布循环运行时。

        Args: lease, lanes, options, read_knobs, before_lanes。
        """
        self._lease = lease
        self._lanes = lanes
        self._options = options
        self._read_knobs = read_knobs
        self._before_lanes = before_lanes
        self._stopped = asyncio.Event()
        self._idle = asyncio.Event()
        self._idle.set()
        self._is_leader = False
        self._reconciled_at_s = 0.0

    @property
    def is_leader(self) -> bool:
        """返回当前是否持有发布租约。"""
        return self._is_leader

    async def run(self) -> None:
        """持续执行发布循环直至收到停止信号。"""
        while not self._stopped.is_set():
            self._idle.clear()
            try:
                await self.tick()
            except Exception as error:
                _logger.error(
                    "publisher_tick_failed",
                    "发布循环这一拍出错，下一拍继续",
                    error_type=type(error).__name__,
                )
            finally:
                self._idle.set()
            await self._pause(self._options.window_s)

    async def tick(self) -> None:
        """执行单拍续约、对账与推送。"""
        token = _bind_tick_trace()
        try:
            if not await self._hold_lease():
                return
            await self._run_lanes(is_reconcile_due=self._is_reconcile_due())
        finally:
            reset_log_context(token)

    async def _run_lanes(self, *, is_reconcile_due: bool) -> None:
        """在单拍预算内运行全部推送链路。Args: is_reconcile_due。"""
        try:
            async with asyncio.timeout(self._options.tick_budget_s()):
                if is_reconcile_due:
                    await self._refresh_knobs()
                if self._before_lanes is not None:
                    await self._before_lanes()
                await asyncio.gather(
                    *(
                        self._run_lane(lane, is_reconcile_due=is_reconcile_due)
                        for lane in self._lanes
                    )
                )
        except TimeoutError:
            self._forget_all()
            _logger.warning(
                "publisher_tick_overran",
                "这一拍超出租约预算，已截断，下一拍从全量帧重来",
            )

    async def _refresh_knobs(self) -> None:
        """重读运行参数并更新循环与链路配置。"""
        if self._read_knobs is None:
            return
        try:
            knobs = await self._read_knobs()
        except Exception as error:
            _logger.warning(
                "publisher_knobs_read_failed",
                "运行参数读取失败，沿用当前节奏",
                error_type=type(error).__name__,
            )
            return
        self._options = replace(
            self._options,
            window_s=knobs.window_s,
            reconcile_interval_s=knobs.reconcile_interval_s,
        )
        for lane in self._lanes:
            lane.resize(knobs.max_items)

    async def _run_lane(self, lane: Lane, *, is_reconcile_due: bool) -> None:
        """执行单条推送链路的对账与发布。Args: lane, is_reconcile_due。"""
        try:
            if is_reconcile_due:
                await lane.reconcile()
            await lane.tick()
        except Exception as error:
            _logger.error(
                "publisher_lane_failed",
                "一条推送链路这一拍出错，另一条不受影响",
                lane=lane.name,
                error_type=type(error).__name__,
            )

    def stop(self) -> None:
        """标记发布循环停止接收新拍次。"""
        self._stopped.set()

    async def drain(self, timeout_s: float) -> None:
        """等待当前拍次在超时内结束。Args: timeout_s。"""
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._idle.wait(), timeout=timeout_s)

    async def release(self) -> None:
        """主动释放持有的发布租约。"""
        if not self._is_leader:
            return
        self._is_leader = False
        self._forget_all()
        await self._lease.release()
        _logger.info("publisher_lease_released", "已让出发布租约")

    def _forget_all(self) -> None:
        """清空全部推送链路的缓存状态。"""
        for lane in self._lanes:
            lane.forget_all()

    async def _hold_lease(self) -> bool:
        """续约或尝试获取发布租约。"""
        if self._is_leader:
            if await self._lease.renew():
                return True
            self._is_leader = False
            self._forget_all()
            _logger.error("publisher_lease_lost", "租约续期失败，立刻停止推送")
            return False
        is_acquired = await self._lease.acquire()
        if is_acquired:
            _logger.info(
                "publisher_lease_acquired", "接管实时发布，本副本成为 leader"
            )
        self._is_leader = is_acquired
        return is_acquired

    def _is_reconcile_due(self) -> bool:
        """判断当前拍次是否到达对账周期。"""
        now_s = asyncio.get_running_loop().time()
        if now_s - self._reconciled_at_s < self._options.reconcile_interval_s:
            return False
        self._reconciled_at_s = now_s
        return True

    async def _pause(self, delay_s: float) -> None:
        """等待合并窗口时间或提前响应停止信号。Args: delay_s。"""
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._stopped.wait(), timeout=delay_s)


def build_runtime(container: Container) -> PublisherRuntime:
    """按依赖容器装配发布循环运行时。Args: container。"""
    settings = container.settings
    dirty_feed = DatasetDirtyFeed(popper=container.cache)
    dataset_lookup = DatabaseDatasetLookup(
        database=PairedSessions(
            container.database, container.resolved_timeseries_database
        ),
        latest_cache=container.dataset.latest_cache,
    )
    return PublisherRuntime(
        lease=container.lease,
        lanes=(
            _dashboard_lane(container, dataset_lookup, dirty_feed),
            _collect_lane(container),
            _dataset_lane(container, dataset_lookup, dirty_feed),
        ),
        options=LoopOptions(
            window_s=settings.publish_window_ms / MS_PER_S,
            reconcile_interval_s=settings.publish_reconcile_interval_s,
            lease_ttl_s=settings.publish_lease_ttl_s,
        ),
        read_knobs=lambda: read_knobs(container.database, settings),
        before_lanes=dirty_feed.drain,
    )


def _dashboard_lane(
    container: Container,
    dataset_lookup: DatabaseDatasetLookup,
    dirty_feed: DatasetDirtyFeed,
) -> Lane:
    """装配大屏实时推送链路。

    Args: container, dataset_lookup, dirty_feed。
    """
    settings = container.settings
    publisher = DashboardPublisher(
        plans=DatabasePlanSource(database=container.database),
        viewers=container.viewers,
        snapshots=container.snapshots,
        realtime=container.realtime,
        options=PublishOptions(max_items=settings.publish_max_items),
        states=SourceStateSource(
            container.history, database=container.state_database
        ),
        datasets=dataset_lookup,
        dirty_feed=dirty_feed,
    )
    reconciler = TopicReconciler(
        dashboards=DatabaseDashboardIndex(database=container.database),
        realtime=container.realtime,
    )
    grants = PublicGrantReconciler(
        dashboards=DatabasePublishedIndex(database=container.database),
        realtime=container.realtime,
    )

    def resize(max_items: int) -> None:
        """更新大屏发布单帧条目上限。Args: max_items。"""
        publisher.options = PublishOptions(max_items=max_items)

    return Lane(
        name="dashboard",
        reconcile=lambda: _reconcile_dashboards(reconciler, grants),
        tick=lambda: _publish_dashboards(publisher),
        forget_all=publisher.forget_all,
        resize=resize,
    )


def _collect_lane(container: Container) -> Lane:
    """装配采集配置页实时推送链路。Args: container。"""
    settings = container.settings
    publisher = SourceLivePublisher(
        plans=DatabaseLivePlanSource(database=container.database),
        watchers=container.collect_watchers,
        snapshots=container.snapshots,
        realtime=container.realtime,
        options=LiveOptions(
            max_items=settings.publish_max_items,
            batch_points=settings.collect_live_max_points,
            plan_ttl_s=settings.collect_live_plan_ttl_s,
        ),
        states=SourceStateSource(
            container.history, database=container.state_database
        ),
    )
    reconciler = CollectTopicReconciler(
        sources=DatabaseSourceIndex(database=container.database),
        realtime=container.realtime,
    )

    def resize(max_items: int) -> None:
        """更新采集发布单帧条目上限。Args: max_items。"""
        publisher.options = replace(publisher.options, max_items=max_items)

    return Lane(
        name="collect",
        reconcile=reconciler.reconcile,
        tick=lambda: _publish_collect(publisher),
        forget_all=publisher.forget_all,
        resize=resize,
    )


def _dataset_lane(
    container: Container,
    dataset_lookup: DatabaseDatasetLookup,
    dirty_feed: DatasetDirtyFeed,
) -> Lane:
    """装配台账变更事件推送链路。

    Args: container, dataset_lookup, dirty_feed。
    """
    watchers = container.dataset_watchers or DatasetWatchers(
        source=container.viewers.source
    )
    publisher = DatasetEventPublisher(
        lookup=dataset_lookup,
        watchers=watchers,
        dirty=dirty_feed,
        realtime=container.realtime,
    )
    reconciler = DatasetTopicReconciler(
        tables=DatabaseTableIndex(database=container.database),
        realtime=container.realtime,
    )
    return Lane(
        name="dataset",
        reconcile=reconciler.reconcile,
        tick=lambda: _publish_dataset(publisher),
        forget_all=publisher.forget_all,
    )


async def _reconcile_dashboards(
    topics: TopicReconciler, grants: PublicGrantReconciler
) -> None:
    """执行大屏主题与匿名授权对账。Args: topics, grants。"""
    await topics.reconcile()
    await grants.reconcile()


async def _publish_dashboards(publisher: DashboardPublisher) -> None:
    """执行一次大屏实时值推送。Args: publisher。"""
    report = await publisher.publish_once()
    if report.items:
        _logger.info(
            "dashboard_values_published",
            "大屏实时值已推送",
            dashboards=report.dashboards,
            items=report.items,
        )


async def _publish_collect(publisher: SourceLivePublisher) -> None:
    """执行一次采集实时值推送。Args: publisher。"""
    report = await publisher.publish_once()
    if report.items:
        _logger.info(
            "collect_values_published",
            "采集实时值已推送",
            sources=report.sources,
            items=report.items,
        )


async def _publish_dataset(publisher: DatasetEventPublisher) -> None:
    """执行一次台账变更事件推送。Args: publisher。"""
    report = await publisher.publish_once()
    if report.items:
        _logger.info(
            "dataset_events_published",
            "台账变更事件已推送",
            tables=report.tables,
            items=report.items,
        )


async def selfcheck(container: Container) -> None:
    """检查发布角色依赖可达性并记录日志。Args: container。"""
    settings = container.settings
    _logger.info(
        "publisher_selfcheck",
        "publisher 依赖自检",
        postgres=settings.postgres_target(),
        redis=settings.redis_target(),
        is_postgres_reachable=await container.database.ping(),
        is_redis_reachable=await container.snapshots.ping(),
    )


@dataclass(frozen=True)
class PublisherProcess:
    """发布角色运行上下文。"""

    runtime: PublisherRuntime
    container: Container
    wait: Wait


async def run_until_stopped(
    process: PublisherProcess, *, drain_timeout_s: float
) -> None:
    """运行发布循环直至停止并按序释放资源。Args: process, drain_timeout_s。"""
    task = asyncio.create_task(process.runtime.run())
    try:
        await process.wait()
    finally:
        process.runtime.stop()
        await process.runtime.drain(drain_timeout_s)
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        await process.runtime.release()
        await _release(process.container)
    _logger.info("publisher_stopped", "publisher 已退出")


async def _release(container: Container) -> None:
    """关闭容器持有的长生命周期资源。Args: container。"""
    await container.close()


def _bind_tick_trace() -> Token[LogContext]:
    """为当前发布拍次绑定链路上下文。"""
    return bind_log_context(
        trace_id=uuid7().hex[:_TRACE_ID_LENGTH],
        span_id=uuid7().hex[:_SPAN_ID_LENGTH],
        route="publisher.tick",
    )


async def serve(settings: Settings, *, wait: Wait) -> None:
    """装配发布角色并运行至收到终止信号。Args: settings, wait。"""
    container = build_container(settings)
    try:
        await selfcheck(container)
        async with container.database.session() as session:
            effective = await param_service.startup_settings(
                session, settings, ("live",)
            )
    except BaseException:
        await _release(container)
        raise
    container = replace(container, settings=effective)
    await run_until_stopped(
        PublisherProcess(
            runtime=build_runtime(container), container=container, wait=wait
        ),
        drain_timeout_s=settings.app_drain_timeout_s,
    )


def run(settings: Settings) -> None:  # pragma: no cover - 进程入口
    """发布角色进程入口。Args: settings。"""
    configure_logging(
        service=settings.app_name,
        role=settings.app_role,
        instance=settings.app_instance,
        level=settings.app_log_level,
        log_format=settings.app_log_format,
    )
    asyncio.run(serve(settings, wait=wait_for_termination))

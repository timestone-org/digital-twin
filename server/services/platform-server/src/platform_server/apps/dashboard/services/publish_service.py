"""提供面向活跃观看者的大屏实时数据帧发布能力。"""

import asyncio
import uuid
from bisect import bisect_right
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field

from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent, get_logger
from platform_server.apps.collect.services import SnapshotSource
from platform_server.apps.collect.services.point_frames import (
    UNAVAILABLE_REASON,
    Item,
    build_items,
    changed_items,
    error_items,
    index_by_node_key,
    shards,
    warn_non_finite,
)
from platform_server.apps.collect.services.state_source import SourceStateSource
from platform_server.apps.dashboard.services.publish_plan import (
    DashboardPlan,
    PlanLookup,
    PlanSource,
)
from platform_server.apps.dashboard.services.topics import topic_of
from platform_server.apps.dashboard.services.viewers import SubscriptionViewers
from platform_server.realtime import FramePublisher

_logger = get_logger("platform.dashboard.publish")
_CONCURRENT_DASHBOARDS = 3  # 并发发布大屏上限


@dataclass(frozen=True)
class PublishOptions:
    """定义单次大屏发布的批量大小配置。"""

    max_items: int


@dataclass(frozen=True)
class PublishReport:
    """汇总单次大屏发布覆盖的大屏数量与条目总数。"""

    dashboards: int
    items: int


@dataclass
class DashboardPublisher:
    """按活跃观看集合向大屏主题发布实时数据帧。"""

    plans: PlanSource
    viewers: SubscriptionViewers
    snapshots: SnapshotSource
    realtime: FramePublisher
    options: PublishOptions
    states: SourceStateSource
    _last_started: uuid.UUID | None = field(default=None, init=False)
    _watchers: dict[uuid.UUID, frozenset[uuid.UUID]] = field(
        default_factory=dict[uuid.UUID, frozenset[uuid.UUID]], init=False
    )
    _plans: dict[uuid.UUID, DashboardPlan] = field(
        default_factory=dict[uuid.UUID, DashboardPlan], init=False
    )
    _sent: dict[uuid.UUID, dict[str, Item]] = field(
        default_factory=dict[uuid.UUID, dict[str, Item]], init=False
    )

    async def publish_once(self) -> PublishReport:
        """执行一轮发布，向当前存在观看者的大屏发送实时数据。"""
        watchers = await self.viewers.active()
        self._forget_gone(watchers)
        lookups = await self.plans.load_many(tuple(watchers), self._plans)
        source_ids = {
            source_id
            for lookup in lookups.values()
            if lookup.plan is not None
            for source_id in lookup.plan.source_ids
        }
        online_sources = await self.states.online_ids(sorted(source_ids))
        ordered = sorted(watchers)
        cursor = (
            bisect_right(ordered, self._last_started)
            if self._last_started is not None
            else 0
        )
        pending = iter(ordered[cursor:] + ordered[:cursor])
        async with asyncio.TaskGroup() as group:
            workers = [
                group.create_task(
                    self._publish_worker(
                        pending, watchers, lookups, online_sources
                    )
                )
                for _ in range(min(len(ordered), _CONCURRENT_DASHBOARDS))
            ]
        return PublishReport(
            dashboards=len(watchers),
            items=sum(worker.result() for worker in workers),
        )

    async def _publish_worker(
        self,
        pending: Iterator[uuid.UUID],
        watchers: Mapping[uuid.UUID, frozenset[uuid.UUID]],
        lookups: Mapping[uuid.UUID, PlanLookup],
        online_sources: frozenset[uuid.UUID],
    ) -> int:
        """逐个处理待发布大屏并返回累计发送条目数。

        Args: pending, watchers, lookups, online_sources。
        """
        total = 0
        for dashboard_id in pending:
            self._last_started = dashboard_id
            subscriptions = watchers[dashboard_id]
            is_full = self._is_new_audience(dashboard_id, subscriptions)
            total += await self._publish_one(
                dashboard_id,
                lookups.get(dashboard_id),
                online_sources,
                is_full=is_full,
            )
            self._watchers[dashboard_id] = subscriptions
        return total

    def forget_all(self) -> None:
        """清空已记录的观看者与发布状态以在下次触发全量发送。"""
        self._watchers.clear()
        self._plans.clear()
        self._sent.clear()

    async def _publish_one(
        self,
        dashboard_id: uuid.UUID,
        lookup: PlanLookup | None,
        online_sources: frozenset[uuid.UUID],
        *,
        is_full: bool,
    ) -> int:
        """向单张大屏发送全量或增量实时数据帧。

        Args: dashboard_id, lookup, online_sources, is_full。
        """
        plan, is_reloaded = self._plan_of(dashboard_id, lookup)
        if plan is None or not plan.node_keys:
            return 0
        is_full_frame = is_full or is_reloaded
        items = await self._items_of(
            plan, dashboard_id, plan.source_ids & online_sources
        )
        fresh = changed_items(items, self._sent.get(dashboard_id, {}))
        warn_non_finite(fresh, topic=topic_of(dashboard_id))
        outgoing = items if is_full_frame else fresh
        if not outgoing:
            return 0
        if is_full_frame:
            self._sent[dashboard_id] = {}
        return await self._send(dashboard_id, outgoing)

    async def _items_of(
        self,
        plan: DashboardPlan,
        dashboard_id: uuid.UUID,
        online_sources: frozenset[uuid.UUID],
    ) -> list[Item]:
        """获取大屏绑定点位的当前实时条目，快照不可用时返回错误条目。

        Args: plan, dashboard_id, online_sources。
        """
        try:
            readings = await self.snapshots.read(plan.node_keys)
        except DependencyUnavailable:
            _logger.error(
                "snapshot_read_failed",
                "读点位快照失败，本屏整批标为取不到",
                dashboard_id=str(dashboard_id),
                points=len(plan.node_keys),
            )
            return error_items(plan.node_keys, reason=UNAVAILABLE_REASON)
        return build_items(plan.node_keys, readings, online_sources)

    async def _send(self, dashboard_id: uuid.UUID, outgoing: list[Item]) -> int:
        """分片发送大屏实时条目并返回成功发送的数量。

        Args: dashboard_id, outgoing。
        """
        topic = topic_of(dashboard_id)
        traceparent = current_traceparent()
        sent = self._sent.setdefault(dashboard_id, {})
        total = 0
        for shard in shards(outgoing, self.options.max_items):
            is_sent = await self.realtime.publish(
                topic=topic, items=shard, traceparent=traceparent
            )
            if not is_sent:
                _logger.warning(
                    "dashboard_frame_dropped",
                    "一批大屏实时值没能推出去，客户端会看到 seq 缺口",
                    dashboard_id=str(dashboard_id),
                    items=len(shard),
                )
                return total
            sent.update(index_by_node_key(shard))
            total += len(shard)
        return total

    def _plan_of(
        self, dashboard_id: uuid.UUID, lookup: PlanLookup | None
    ) -> tuple[DashboardPlan | None, bool]:
        """解析单张大屏本轮的发布计划及其是否重载。

        Args: dashboard_id, lookup。
        """
        if lookup is None or lookup.plan is None:
            self._forget(dashboard_id)
            return None, False
        self._plans[dashboard_id] = lookup.plan
        return lookup.plan, lookup.is_reloaded

    def _is_new_audience(
        self, dashboard_id: uuid.UUID, subscriptions: frozenset[uuid.UUID]
    ) -> bool:
        """判断大屏本轮是否存在新增观看订阅。

        Args: dashboard_id, subscriptions。
        """
        return bool(
            subscriptions - self._watchers.get(dashboard_id, frozenset())
        )

    def _forget_gone(
        self, watchers: Mapping[uuid.UUID, frozenset[uuid.UUID]]
    ) -> None:
        """清理已无观看者的大屏对应状态。

        Args: watchers。
        """
        for dashboard_id in list(self._watchers):
            if dashboard_id not in watchers:
                self._forget(dashboard_id)

    def _forget(self, dashboard_id: uuid.UUID) -> None:
        """移除指定大屏关联的全部发布状态。

        Args: dashboard_id。
        """
        self._watchers.pop(dashboard_id, None)
        self._plans.pop(dashboard_id, None)
        self._sent.pop(dashboard_id, None)

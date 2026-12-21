"""提供面向活跃观看者的大屏实时点位与台账事件推送能力。"""

import asyncio
import time
import uuid
from bisect import bisect_right
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import cast

from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent, get_logger
from platform_server.apps.collect.services import PointReading, SnapshotSource
from platform_server.apps.collect.services.point_frames import (
    KEY_NODE,
    UNAVAILABLE_REASON,
    Item,
    build_items,
    changed_items,
    error_items,
    index_by_node_key,
    shards,
    warn_non_finite,
)
from platform_server.apps.collect.services.snapshot_source import (
    SnapshotRevisions,
)
from platform_server.apps.collect.services.state_source import SourceStateSource
from platform_server.apps.dashboard.services.publish_plan import (
    DashboardPlan,
    PlanLookup,
    PlanSource,
)
from platform_server.apps.dashboard.services.topics import topic_of
from platform_server.apps.dashboard.services.viewers import (
    ActiveAudience,
    SubscriptionViewers,
)
from platform_server.apps.dataset.services.dirty_feed import DirtyConsumer
from platform_server.apps.dataset.services.frames import (
    KEY_DATASET,
    build_dataset_change_item,
    build_dataset_items,
    changed_dataset_items,
    index_by_dataset_key,
)
from platform_server.apps.dataset.services.live_publisher import DatasetLookup
from platform_server.apps.dataset.services.record_read import LatestByCode
from platform_server.realtime import (
    BatchFramePublisher,
    DirectFramePublisher,
    FramePublisher,
    PublishFrame,
)

_logger = get_logger("platform.dashboard.publish")
_CONCURRENT_DASHBOARDS = 3  # 并发发布大屏上限
DEFAULT_DATASET_RECONCILE_S = 300.0  # 台账兜底全量校验周期秒数

Ticker = Callable[[], float]  # 单调时钟函数
RevisionsFn = Callable[[Sequence[uuid.UUID]], Awaitable[SnapshotRevisions]]


@dataclass(frozen=True)
class PublishOptions:
    """定义单次大屏发布的批量大小配置。"""

    max_items: int


@dataclass(frozen=True)
class PublishReport:
    """汇总单次大屏发布覆盖的大屏数量与条目总数。"""

    dashboards: int
    items: int


@dataclass(frozen=True)
class _TickData:
    """汇总单拍跨大屏共享的读侧快照与脏台账上下文。"""

    audiences: Mapping[uuid.UUID, ActiveAudience]
    lookups: Mapping[uuid.UUID, PlanLookup]
    online_sources: frozenset[uuid.UUID]
    revisions: SnapshotRevisions | None
    readings: Mapping[str, PointReading] | None
    is_snapshot_down: bool
    dirty_codes: frozenset[str]
    latest_datasets: Mapping[str, LatestByCode]
    is_dataset_reconcile: bool


@dataclass(frozen=True)
class _FramePayload:
    """描述单张大屏本拍计算出的全量与增量待发条目。"""

    full_items: list[Item]
    delta_items: list[Item]
    is_full_broadcast: bool
    direct_targets: tuple[uuid.UUID, ...]


@dataclass
class DashboardPublisher:
    """按活跃观看集合向大屏主题发布实时点位与台账数据帧。"""

    plans: PlanSource
    viewers: SubscriptionViewers
    snapshots: SnapshotSource
    realtime: FramePublisher
    options: PublishOptions
    states: SourceStateSource
    datasets: DatasetLookup | None = None
    dirty_feed: DirtyConsumer | None = None
    dataset_reconcile_s: float = DEFAULT_DATASET_RECONCILE_S
    ticker: Ticker = time.monotonic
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
    _sent_datasets: dict[uuid.UUID, dict[str, Item]] = field(
        default_factory=dict[uuid.UUID, dict[str, Item]], init=False
    )
    _last_online: dict[uuid.UUID, frozenset[uuid.UUID]] = field(
        default_factory=dict[uuid.UUID, frozenset[uuid.UUID]], init=False
    )
    _last_lease: dict[uuid.UUID, str | None] = field(
        default_factory=dict[uuid.UUID, str | None], init=False
    )
    _last_revs: dict[uuid.UUID, dict[uuid.UUID, str | None]] = field(
        default_factory=dict[uuid.UUID, dict[uuid.UUID, str | None]],
        init=False,
    )
    _last_dataset_reconcile_s: float = field(default=float("-inf"), init=False)

    async def publish_once(self) -> PublishReport:
        """执行一轮发布，向当前存在观看者的大屏发送实时点位与台账数据。"""
        audiences = await self.viewers.active_audiences()
        self._forget_gone(audiences)
        lookups = await self.plans.load_many(tuple(audiences), self._plans)
        tick = await self._prepare_tick(audiences, lookups)
        ordered = sorted(audiences)
        cursor = (
            bisect_right(ordered, self._last_started)
            if self._last_started is not None
            else 0
        )
        pending = iter(ordered[cursor:] + ordered[:cursor])
        async with asyncio.TaskGroup() as group:
            workers = [
                group.create_task(self._publish_worker(pending, tick))
                for _ in range(min(len(ordered), _CONCURRENT_DASHBOARDS))
            ]
        return PublishReport(
            dashboards=len(audiences),
            items=sum(worker.result() for worker in workers),
        )

    def forget_all(self) -> None:
        """清空已记录的观看者与发布状态以在下次触发全量发送。"""
        self._watchers.clear()
        self._plans.clear()
        self._sent.clear()
        self._sent_datasets.clear()
        self._last_online.clear()
        self._last_lease.clear()
        self._last_revs.clear()
        self._last_dataset_reconcile_s = float("-inf")

    async def _prepare_tick(
        self,
        audiences: Mapping[uuid.UUID, ActiveAudience],
        lookups: Mapping[uuid.UUID, PlanLookup],
    ) -> _TickData:
        """汇总本拍所需的采集运行态、去重点位快照与台账最新值。

        Args: audiences, lookups。
        """
        source_ids = sorted(
            {
                source_id
                for lookup in lookups.values()
                if lookup.plan is not None
                for source_id in lookup.plan.source_ids
            }
        )
        online_sources = await self.states.online_ids(source_ids)
        revisions = await _read_revisions(self.snapshots, source_ids)
        dirty_codes: frozenset[str] = (
            self.dirty_feed.take("dashboard")
            if self.dirty_feed is not None
            else frozenset()
        )
        now = self.ticker()
        is_reconcile = (
            self.datasets is not None
            and now - self._last_dataset_reconcile_s >= self.dataset_reconcile_s
        )
        if is_reconcile:
            self._last_dataset_reconcile_s = now
        needed_points, needed_codes = self._collect_needed(
            audiences,
            lookups,
            online_sources,
            revisions,
            dirty_codes,
            is_reconcile,
        )
        readings, is_snapshot_down = await self._read_batch_snapshots(
            needed_points
        )
        latest_datasets = await self._read_batch_datasets(needed_codes)
        return _TickData(
            audiences=audiences,
            lookups=lookups,
            online_sources=online_sources,
            revisions=revisions,
            readings=readings,
            is_snapshot_down=is_snapshot_down,
            dirty_codes=dirty_codes,
            latest_datasets=latest_datasets,
            is_dataset_reconcile=is_reconcile,
        )

    def _collect_needed(
        self,
        audiences: Mapping[uuid.UUID, ActiveAudience],
        lookups: Mapping[uuid.UUID, PlanLookup],
        online_sources: frozenset[uuid.UUID],
        revisions: SnapshotRevisions | None,
        dirty_codes: frozenset[str],
        is_reconcile: bool,
    ) -> tuple[list[str], list[str]]:
        """筛选本拍真正需要读取快照的点位键与需要查库的台账编码。

        Args: audiences, lookups, online_sources, revisions, dirty_codes,
            is_reconcile。
        """
        point_keys: dict[str, None] = {}
        dataset_codes: set[str] = set()
        for dashboard_id, audience in audiences.items():
            lookup = lookups.get(dashboard_id)
            if lookup is None or lookup.plan is None:
                continue
            plan = lookup.plan
            is_new = self._is_new_audience(dashboard_id, audience.subscriptions)
            is_full = is_new or lookup.is_reloaded
            if self._needs_point_read(
                dashboard_id,
                plan,
                plan.source_ids & online_sources,
                revisions,
                is_full=is_full,
            ):
                for node_key in plan.node_keys:
                    point_keys[node_key] = None
            if self._needs_dataset_read(
                dashboard_id,
                plan,
                dirty_codes,
                is_full=is_full,
                is_reconcile=is_reconcile,
            ):
                dataset_codes.update(plan.dataset_codes)
        return list(point_keys), sorted(dataset_codes)

    def _needs_point_read(
        self,
        dashboard_id: uuid.UUID,
        plan: DashboardPlan,
        online_for_plan: frozenset[uuid.UUID],
        revisions: SnapshotRevisions | None,
        *,
        is_full: bool,
    ) -> bool:
        """判断单张大屏本拍是否需要重读采集快照。

        Args: dashboard_id, plan, online_for_plan, revisions, is_full。
        """
        if not plan.node_keys:
            return False
        if (
            is_full
            or dashboard_id not in self._sent
            or self._last_online.get(dashboard_id) != online_for_plan
            or revisions is None
            or self._last_lease.get(dashboard_id) != revisions.lease_token
        ):
            return True
        return _revisions_changed(
            plan.source_ids, revisions, self._last_revs.get(dashboard_id)
        )

    def _needs_dataset_read(
        self,
        dashboard_id: uuid.UUID,
        plan: DashboardPlan,
        dirty_codes: frozenset[str],
        *,
        is_full: bool,
        is_reconcile: bool,
    ) -> bool:
        """判断单张大屏本拍是否需要读取关联台账最新值。

        Args: dashboard_id, plan, dirty_codes, is_full, is_reconcile。
        """
        if self.datasets is None or not plan.dataset_keys:
            return False
        return (
            is_full
            or is_reconcile
            or dashboard_id not in self._sent_datasets
            or bool(plan.dataset_codes & dirty_codes)
        )

    async def _read_batch_snapshots(
        self, node_keys: list[str]
    ) -> tuple[dict[str, PointReading] | None, bool]:
        """批量读取本拍全部活跃大屏去重后的点位快照。Args: node_keys。"""
        if not node_keys:
            return {}, False
        try:
            return await self.snapshots.read(node_keys), False
        except DependencyUnavailable:
            _logger.error(
                "snapshot_read_failed",
                "读点位快照失败，本拍受影响大屏整批标为取不到",
                points=len(node_keys),
            )
            return None, True

    async def _read_batch_datasets(
        self, codes: list[str]
    ) -> dict[str, LatestByCode]:
        """批量读取本拍涉及的台账最新值，失败时降级为空集合。Args: codes。"""
        if self.datasets is None or not codes:
            return {}
        try:
            return await self.datasets.read_by_codes(codes)
        except Exception as error:
            _logger.warning(
                "dashboard_dataset_read_failed",
                "读取台账最新值失败，等待下一拍或兜底轮次补齐",
                tables=len(codes),
                error_type=type(error).__name__,
            )
            return {}

    async def _publish_worker(
        self, pending: Iterator[uuid.UUID], tick: _TickData
    ) -> int:
        """逐个处理待发布大屏并返回累计发送条目数。Args: pending, tick。"""
        total = 0
        for dashboard_id in pending:
            self._last_started = dashboard_id
            audience = tick.audiences[dashboard_id]
            total += await self._publish_one(dashboard_id, audience, tick)
            self._watchers[dashboard_id] = audience.subscriptions
        return total

    async def _publish_one(
        self,
        dashboard_id: uuid.UUID,
        audience: ActiveAudience,
        tick: _TickData,
    ) -> int:
        """向单张大屏发送点位与台账实时数据帧。

        Args: dashboard_id, audience, tick。
        """
        plan, is_reloaded = self._plan_of(
            dashboard_id, tick.lookups.get(dashboard_id)
        )
        if plan is None or (not plan.node_keys and not plan.dataset_keys):
            return 0
        payload = self._build_payload(
            dashboard_id, plan, audience, tick, is_reloaded=is_reloaded
        )
        return await self._deliver(dashboard_id, payload)

    def _build_payload(
        self,
        dashboard_id: uuid.UUID,
        plan: DashboardPlan,
        audience: ActiveAudience,
        tick: _TickData,
        *,
        is_reloaded: bool,
    ) -> _FramePayload:
        """计算单张大屏本拍的完整快照条目、增量条目与定向连接集合。

        Args: dashboard_id, plan, audience, tick, is_reloaded。
        """
        previous_subs = self._watchers.get(dashboard_id, frozenset())
        new_subs = audience.subscriptions - previous_subs
        is_full = bool(new_subs) or is_reloaded
        point_full, point_delta = self._point_entries(
            dashboard_id, plan, tick, is_full=is_full
        )
        ds_full, ds_delta = self._dataset_entries(
            dashboard_id, plan, tick, is_full=is_full
        )
        direct_targets = self._direct_targets(
            previous_subs=previous_subs,
            new_subs=new_subs,
            connections=audience.connections,
            is_reloaded=is_reloaded,
        )
        return _FramePayload(
            full_items=[*point_full, *ds_full],
            delta_items=[*point_delta, *ds_delta],
            is_full_broadcast=is_full and not direct_targets,
            direct_targets=direct_targets,
        )

    def _point_entries(
        self,
        dashboard_id: uuid.UUID,
        plan: DashboardPlan,
        tick: _TickData,
        *,
        is_full: bool,
    ) -> tuple[list[Item], list[Item]]:
        """计算单张大屏的点位全量条目与增量条目。

        Args: dashboard_id, plan, tick, is_full。
        """
        if not plan.node_keys:
            return [], []
        online_for_plan = plan.source_ids & tick.online_sources
        if not self._needs_point_read(
            dashboard_id, plan, online_for_plan, tick.revisions, is_full=is_full
        ):
            return [], []
        items = (
            error_items(plan.node_keys, reason=UNAVAILABLE_REASON)
            if tick.is_snapshot_down or tick.readings is None
            else build_items(plan.node_keys, tick.readings, online_for_plan)
        )
        fresh = changed_items(items, self._sent.get(dashboard_id, {}))
        warn_non_finite(fresh, topic=topic_of(dashboard_id))
        self._remember_revisions(dashboard_id, plan, online_for_plan, tick)
        return items, fresh

    def _dataset_entries(
        self,
        dashboard_id: uuid.UUID,
        plan: DashboardPlan,
        tick: _TickData,
        *,
        is_full: bool,
    ) -> tuple[list[Item], list[Item]]:
        """计算单张大屏的台账标量全量条目、增量条目与变更通知。

        Args: dashboard_id, plan, tick, is_full。
        """
        if not self._needs_dataset_read(
            dashboard_id,
            plan,
            tick.dirty_codes,
            is_full=is_full,
            is_reconcile=tick.is_dataset_reconcile,
        ):
            return [], []
        if not tick.latest_datasets and not (
            plan.dataset_codes & tick.dirty_codes
        ):
            return [], []
        items = build_dataset_items(plan.dataset_keys, tick.latest_datasets)
        fresh = changed_dataset_items(
            items, self._sent_datasets.get(dashboard_id, {})
        )
        dirty_here = sorted(plan.dataset_codes & tick.dirty_codes)
        changes = [
            build_dataset_change_item(
                code,
                ts=(
                    tick.latest_datasets[code].ts
                    if code in tick.latest_datasets
                    else None
                ),
            )
            for code in dirty_here
        ]
        return items, [*fresh, *changes]

    def _direct_targets(
        self,
        *,
        previous_subs: frozenset[uuid.UUID],
        new_subs: frozenset[uuid.UUID],
        connections: Mapping[uuid.UUID, uuid.UUID],
        is_reloaded: bool,
    ) -> tuple[uuid.UUID, ...]:
        """在满足定向条件时返回仅需补发全量帧的新连接标识列表。

        Args: previous_subs, new_subs, connections, is_reloaded。
        """
        if (
            is_reloaded
            or not previous_subs
            or not new_subs
            or not isinstance(self.realtime, DirectFramePublisher)
        ):
            return ()
        if not all(sub in connections for sub in new_subs):
            return ()
        return tuple(dict.fromkeys(connections[sub] for sub in new_subs))

    async def _deliver(
        self, dashboard_id: uuid.UUID, payload: _FramePayload
    ) -> int:
        """按广播或定向策略发送大屏条目并记账成功发送项。

        Args: dashboard_id, payload。
        """
        total = 0
        if payload.direct_targets and payload.full_items:
            total += await self._send_shards(
                dashboard_id,
                payload.full_items,
                target_connections=payload.direct_targets,
                should_record=False,
            )
            if payload.delta_items:
                total += await self._send_shards(
                    dashboard_id,
                    payload.delta_items,
                    target_connections=None,
                    should_record=True,
                )
            return total
        outgoing = (
            payload.full_items
            if payload.is_full_broadcast
            else payload.delta_items
        )
        if not outgoing:
            return 0
        if payload.is_full_broadcast:
            self._sent[dashboard_id] = {}
            self._sent_datasets[dashboard_id] = {}
        return await self._send_shards(
            dashboard_id,
            outgoing,
            target_connections=None,
            should_record=True,
        )

    async def _send_shards(
        self,
        dashboard_id: uuid.UUID,
        outgoing: list[Item],
        *,
        target_connections: tuple[uuid.UUID, ...] | None,
        should_record: bool,
    ) -> int:
        """分片发送大屏条目并在必要时更新已发送状态。

        Args: dashboard_id, outgoing, target_connections, should_record。
        """
        topic = topic_of(dashboard_id)
        traceparent = current_traceparent()
        chunked = shards(outgoing, self.options.max_items)
        if len(chunked) > 1 and isinstance(self.realtime, BatchFramePublisher):
            frames = [
                PublishFrame(
                    topic=topic,
                    items=chunk,
                    target_connections=target_connections,
                )
                for chunk in chunked
            ]
            if not await self.realtime.publish_batch(
                frames, traceparent=traceparent
            ):
                _log_dropped(dashboard_id, len(outgoing))
                return 0
            if should_record:
                self._record_sent(dashboard_id, outgoing)
            return len(outgoing)
        total = 0
        for shard in chunked:
            is_sent = await _send_one(
                self.realtime,
                topic=topic,
                items=shard,
                traceparent=traceparent,
                target_connections=target_connections,
            )
            if not is_sent:
                _log_dropped(dashboard_id, len(shard))
                return total
            if should_record:
                self._record_sent(dashboard_id, shard)
            total += len(shard)
        return total

    def _record_sent(
        self, dashboard_id: uuid.UUID, items: Sequence[Item]
    ) -> None:
        """将已成功送达的点位与台账条目写入本地状态表。

        Args: dashboard_id, items。
        """
        point_items = [item for item in items if KEY_NODE in item]
        if point_items:
            self._sent.setdefault(dashboard_id, {}).update(
                index_by_node_key(point_items)
            )
        dataset_items = [item for item in items if KEY_DATASET in item]
        if dataset_items:
            self._sent_datasets.setdefault(dashboard_id, {}).update(
                index_by_dataset_key(dataset_items)
            )

    def _remember_revisions(
        self,
        dashboard_id: uuid.UUID,
        plan: DashboardPlan,
        online_for_plan: frozenset[uuid.UUID],
        tick: _TickData,
    ) -> None:
        """记录本拍已读快照对应的运行态、租约与版本号基线。

        Args: dashboard_id, plan, online_for_plan, tick。
        """
        self._last_online[dashboard_id] = online_for_plan
        if tick.is_snapshot_down or tick.revisions is None:
            self._last_lease.pop(dashboard_id, None)
            self._last_revs.pop(dashboard_id, None)
            return
        self._last_lease[dashboard_id] = tick.revisions.lease_token
        self._last_revs[dashboard_id] = {
            sid: tick.revisions.by_source.get(sid) for sid in plan.source_ids
        }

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
        self, audiences: Mapping[uuid.UUID, ActiveAudience]
    ) -> None:
        """清理已无观看者的大屏对应状态。Args: audiences。"""
        for dashboard_id in list(self._watchers):
            if dashboard_id not in audiences:
                self._forget(dashboard_id)

    def _forget(self, dashboard_id: uuid.UUID) -> None:
        """移除指定大屏关联的全部发布状态。Args: dashboard_id。"""
        self._watchers.pop(dashboard_id, None)
        self._plans.pop(dashboard_id, None)
        self._sent.pop(dashboard_id, None)
        self._sent_datasets.pop(dashboard_id, None)
        self._last_online.pop(dashboard_id, None)
        self._last_lease.pop(dashboard_id, None)
        self._last_revs.pop(dashboard_id, None)


def _revisions_changed(
    source_ids: frozenset[uuid.UUID],
    revisions: SnapshotRevisions,
    previous: Mapping[uuid.UUID, str | None] | None,
) -> bool:
    """判断本计划关联数据源的版本号是否发生变化或缺失。

    Args: source_ids, revisions, previous。
    """
    current = {sid: revisions.by_source.get(sid) for sid in source_ids}
    return any(rev is None for rev in current.values()) or previous != current


async def _send_one(
    realtime: FramePublisher,
    *,
    topic: str,
    items: list[Item],
    traceparent: str | None,
    target_connections: tuple[uuid.UUID, ...] | None,
) -> bool:
    """发送单个分片，按需走定向连接推送。

    Args: realtime, topic, items, traceparent, target_connections。
    """
    if target_connections and isinstance(realtime, DirectFramePublisher):
        return await realtime.publish_direct(
            topic=topic,
            items=items,
            target_connections=target_connections,
            traceparent=traceparent,
        )
    return await realtime.publish(
        topic=topic, items=items, traceparent=traceparent
    )


async def _read_revisions(
    snapshots: SnapshotSource, source_ids: Sequence[uuid.UUID]
) -> SnapshotRevisions | None:
    """在快照源支持版本号读取时批量拉取数据源快照版本号。

    Args: snapshots, source_ids。
    """
    if not source_ids:
        return None
    method = getattr(snapshots, "revisions", None)
    if not callable(method):
        return None
    revisions_fn = cast(RevisionsFn, method)
    try:
        return await revisions_fn(source_ids)
    except DependencyUnavailable:
        return None


def _log_dropped(dashboard_id: uuid.UUID, items: int) -> None:
    """记录一批大屏实时条目推送失败日志。Args: dashboard_id, items。"""
    _logger.warning(
        "dashboard_frame_dropped",
        "一批大屏实时值没能推出去，客户端会看到 seq 缺口",
        dashboard_id=str(dashboard_id),
        items=items,
    )

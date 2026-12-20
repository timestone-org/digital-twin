"""按活跃订阅关系发布数据源实时点位值。"""

import time
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent, get_logger
from platform_server.apps.collect.services.live_plan import (
    LivePlan,
    LivePlanSource,
)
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
from platform_server.apps.collect.services.snapshot_source import (
    SnapshotSource,
)
from platform_server.apps.collect.services.state_source import SourceStateSource
from platform_server.apps.collect.services.topics import topic_of
from platform_server.apps.collect.services.watchers import SubscriptionWatchers
from platform_server.realtime import FramePublisher

_logger = get_logger("platform.collect.live")

Ticker = Callable[[], float]  # 单调时钟函数
LIVE_HEARTBEAT_S = 15.0  # 全量推送心跳间隔（秒）


@dataclass(frozen=True)
class LiveOptions:
    """实时发布的批处理与分片参数。"""

    max_items: int
    batch_points: int
    plan_ttl_s: float

    def __post_init__(self) -> None:
        """校验点位读取批大小有效。"""
        if self.batch_points < 1:
            raise ValueError("点位读取批大小必须大于零")


@dataclass(frozen=True)
class LiveReport:
    """单拍实时发布的统计结果。"""

    sources: int
    items: int


@dataclass
class _Cached:
    """单个数据源的点位清单与已推送状态缓存。"""

    plan: LivePlan
    loaded_at_s: float
    sent: dict[str, Item] = field(default_factory=dict[str, Item])
    last_full_at_s: float = float("-inf")


@dataclass
class SourceLivePublisher:
    """按活跃订阅集合推送数据源实时值。"""

    plans: LivePlanSource
    watchers: SubscriptionWatchers
    snapshots: SnapshotSource
    realtime: FramePublisher
    options: LiveOptions
    states: SourceStateSource
    ticker: Ticker = time.monotonic
    _watched: dict[uuid.UUID, frozenset[uuid.UUID]] = field(
        default_factory=dict[uuid.UUID, frozenset[uuid.UUID]], init=False
    )
    _cache: dict[uuid.UUID, _Cached] = field(
        default_factory=dict[uuid.UUID, _Cached], init=False
    )

    async def publish_once(self) -> LiveReport:
        """执行一拍，向所有有人订阅的数据源推送实时值。"""
        watched = await self.watchers.active()
        self._forget_gone(watched)
        online_sources = await self.states.online_ids(tuple(watched))
        total = 0
        for source_id, subscriptions in watched.items():
            is_new = bool(
                subscriptions - self._watched.get(source_id, frozenset())
            )
            total += await self._publish_one(
                source_id,
                online_sources.intersection((source_id,)),
                is_new=is_new,
            )
            self._watched[source_id] = subscriptions
        return LiveReport(sources=len(watched), items=total)

    def forget_all(self) -> None:
        """清空全部数据源的推送缓存。"""
        self._watched.clear()
        self._cache.clear()

    async def _publish_one(
        self,
        source_id: uuid.UUID,
        online_sources: frozenset[uuid.UUID],
        *,
        is_new: bool,
    ) -> int:
        """推送单个数据源的实时条目。

        Args: source_id, online_sources, is_new。
        """
        entry, is_changed = await self._plan_of(source_id)
        if entry is None or not entry.plan.node_keys:
            return 0
        node_keys = entry.plan.node_keys
        is_full = (
            is_new
            or is_changed
            or self.ticker() - entry.last_full_at_s >= LIVE_HEARTBEAT_S
        )
        items = await self._items_of(source_id, node_keys, online_sources)
        fresh = changed_items(items, entry.sent)
        warn_non_finite(fresh, topic=topic_of(source_id))
        outgoing = items if is_full else fresh
        if not outgoing:
            return 0
        if is_full:
            entry.sent.clear()
        sent = await self._send(source_id, entry, outgoing)
        if is_full and sent == len(outgoing):
            entry.last_full_at_s = self.ticker()
        return sent

    async def _items_of(
        self,
        source_id: uuid.UUID,
        node_keys: tuple[str, ...],
        online_sources: frozenset[uuid.UUID],
    ) -> list[Item]:
        """分批读取数据源全部点位条目。

        Args: source_id, node_keys, online_sources。
        """
        items: list[Item] = []
        size = self.options.batch_points
        for start in range(0, len(node_keys), size):
            items.extend(
                await self._read_items(
                    source_id, node_keys[start : start + size], online_sources
                )
            )
        return items

    async def _read_items(
        self,
        source_id: uuid.UUID,
        node_keys: tuple[str, ...],
        online_sources: frozenset[uuid.UUID],
    ) -> list[Item]:
        """读取一批点位快照并组装推送条目。

        Args: source_id, node_keys, online_sources。
        """
        try:
            readings = await self.snapshots.read(node_keys)
        except DependencyUnavailable:
            _logger.error(
                "snapshot_read_failed",
                "读点位快照失败，本批点位标为取不到",
                source_id=str(source_id),
                points=len(node_keys),
            )
            return error_items(node_keys, reason=UNAVAILABLE_REASON)
        return build_items(node_keys, readings, online_sources)

    async def _send(
        self, source_id: uuid.UUID, entry: _Cached, outgoing: list[Item]
    ) -> int:
        """将推送条目分片发送并返回成功条数。

        Args: source_id, entry, outgoing。
        """
        topic = topic_of(source_id)
        traceparent = current_traceparent()
        total = 0
        for shard in shards(outgoing, self.options.max_items):
            is_sent = await self.realtime.publish(
                topic=topic, items=shard, traceparent=traceparent
            )
            if not is_sent:
                _logger.warning(
                    "collect_frame_dropped",
                    "一批采集实时值没能推出去，客户端会看到 seq 缺口",
                    source_id=str(source_id),
                    items=len(shard),
                )
                return total
            entry.sent.update(index_by_node_key(shard))
            total += len(shard)
        return total

    async def _plan_of(
        self, source_id: uuid.UUID
    ) -> tuple[_Cached | None, bool]:
        """获取数据源点位清单缓存及变更标记。Args: source_id。"""
        cached = self._cache.get(source_id)
        if cached is not None and not self._is_stale(cached):
            return cached, False
        plan = await self.plans.load(
            source_id, batch_size=self.options.batch_points
        )
        if plan is None:
            self._forget(source_id)
            return None, False
        is_changed = cached is None or cached.plan.node_keys != plan.node_keys
        entry = _Cached(
            plan=plan,
            loaded_at_s=self.ticker(),
            sent={} if cached is None else cached.sent,
            last_full_at_s=(
                float("-inf") if cached is None else cached.last_full_at_s
            ),
        )
        self._cache[source_id] = entry
        return entry, is_changed

    def _is_stale(self, cached: _Cached) -> bool:
        """判断缓存的点位清单是否已到期。Args: cached。"""
        return self.ticker() - cached.loaded_at_s >= self.options.plan_ttl_s

    def _forget_gone(
        self, watched: Mapping[uuid.UUID, frozenset[uuid.UUID]]
    ) -> None:
        """清理已无订阅的数据源缓存。Args: watched。"""
        for source_id in list(self._watched):
            if source_id not in watched:
                self._forget(source_id)

    def _forget(self, source_id: uuid.UUID) -> None:
        """移除指定数据源的订阅与清单缓存。Args: source_id。"""
        self._watched.pop(source_id, None)
        self._cache.pop(source_id, None)

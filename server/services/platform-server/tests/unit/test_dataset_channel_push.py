"""验证台账脏信号推送、缓存失效、快照版本跳过与定向首帧下发契约。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from lib.testing import InMemoryCache, UnavailableCache
from platform_server.apps.collect.services import PointReading
from platform_server.apps.collect.services.snapshot_source import (
    SnapshotRevisions,
)
from platform_server.apps.collect.services.state_source import SourceStateSource
from platform_server.apps.dashboard.services.publish_plan import (
    DashboardPlan,
    PlanLookup,
)
from platform_server.apps.dashboard.services.publish_service import (
    DashboardPublisher,
    PublishOptions,
)
from platform_server.apps.dashboard.services.topics import (
    topic_of as dashboard_topic_of,
)
from platform_server.apps.dashboard.services.viewers import (
    CONNECTION_COLUMN,
    ID_COLUMN,
    TOPIC_COLUMN,
    SubscriptionViewers,
)
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.dirty_feed import DatasetDirtyFeed
from platform_server.apps.dataset.services.frames import (
    KEY_DATASET,
    KEY_KIND,
    KEY_TABLE_CODE,
    KIND_DATASET,
    KIND_DATASET_CHANGED,
    build_dataset_change_item,
    build_dataset_items,
)
from platform_server.apps.dataset.services.latest_cache import (
    CachedLatest,
    DatasetLatestCache,
)
from platform_server.apps.dataset.services.live_publisher import (
    DatasetEventPublisher,
)
from platform_server.apps.dataset.services.record_read import LatestByCode
from platform_server.apps.dataset.services.topic_reconcile import (
    DatasetTopicReconciler,
)
from platform_server.apps.dataset.services.topics import (
    PUBLISHER_NAME as DATASET_PUBLISHER,
)
from platform_server.apps.dataset.services.topics import (
    TOPIC_REQUIRED_CODE as DATASET_CODE,
)
from platform_server.apps.dataset.services.topics import (
    topic_of as dataset_topic_of,
)
from platform_server.apps.dataset.services.watchers import DatasetWatchers
from platform_server.realtime import PublishFrame
from unit.collect_fakes import FakeHistorySource
from unit.publish_fakes import (
    FakeRealtime,
    FakeSnapshotSource,
    FakeViewerSource,
    subscription_row,
)

DASHBOARD_A = uuid.UUID("0198f0c0-0000-7000-8000-0000000000a1")  # 大屏 A
DASHBOARD_B = uuid.UUID("0198f0c0-0000-7000-8000-0000000000a2")  # 大屏 B
TABLE_ID = uuid.UUID("0198f0c0-0000-7000-8000-0000000000d1")  # 台账标识
SOURCE_ID = uuid.UUID("0198f0c0-0000-7000-8000-00000000abcd")  # 数据源标识
POINT_KEY = f"{SOURCE_ID}:temp"  # 点位键
DATASET_KEY = "ds:energy_hourly:kwh"  # 台账列键
MOMENT = datetime(2026, 10, 23, 3, 0, tzinfo=UTC)  # 测试时间


@dataclass
class _RevisionSnapshotSource(FakeSnapshotSource):
    """支持快照版本号读取的测试快照源。"""

    lease_token: str | None = "lease-1"
    revs: dict[uuid.UUID, str | None] = field(
        default_factory=dict[uuid.UUID, str | None]
    )

    async def revisions(
        self, source_ids: Sequence[uuid.UUID]
    ) -> SnapshotRevisions:
        """返回预置的租约令牌与数据源版本号。Args: source_ids。"""
        return SnapshotRevisions(
            lease_token=self.lease_token,
            by_source={sid: self.revs.get(sid) for sid in source_ids},
        )


@dataclass
class _FakeDatasetLookup:
    """返回预置台账最新值并记录查询次数的测试替身。"""

    by_code: dict[str, LatestByCode] = field(
        default_factory=dict[str, LatestByCode]
    )
    asked: list[tuple[str, ...]] = field(default_factory=list[tuple[str, ...]])

    async def read_by_codes(
        self, codes: Sequence[str]
    ) -> dict[str, LatestByCode]:
        """返回预置台账最新状态并记录本次请求的编码。Args: codes。"""
        self.asked.append(tuple(codes))
        return {
            code: self.by_code[code] for code in codes if code in self.by_code
        }

    async def code_map(self) -> dict[str, uuid.UUID]:
        """返回编码到标识的映射。"""
        return {
            code: entry.table_id
            for code, entry in self.by_code.items()
            if entry.table_id is not None
        }


@dataclass
class _DirectBatchRealtime(FakeRealtime):
    """支持定向投递与批量推送的实时中心测试替身。"""

    direct: list[
        tuple[str, list[dict[str, Any]], tuple[uuid.UUID, ...], str | None]
    ] = field(
        default_factory=list[
            tuple[str, list[dict[str, Any]], tuple[uuid.UUID, ...], str | None]
        ]
    )
    batches: list[list[PublishFrame]] = field(
        default_factory=list[list[PublishFrame]]
    )

    async def publish_direct(
        self,
        *,
        topic: str,
        items: list[dict[str, Any]],
        target_connections: Sequence[uuid.UUID],
        traceparent: str | None = None,
    ) -> bool:
        """记录定向单播推送。

        Args: topic, items, target_connections, traceparent。
        """
        self.direct.append(
            (topic, list(items), tuple(target_connections), traceparent)
        )
        return self.is_reachable

    async def publish_batch(
        self,
        frames: Sequence[PublishFrame],
        *,
        traceparent: str | None = None,
    ) -> bool:
        """记录批量推送帧清单。Args: frames, traceparent。"""
        del traceparent
        self.batches.append(list(frames))
        return self.is_reachable


@dataclass
class _StaticPlanSource:
    """按预置字典返回大屏发布计划的测试替身。"""

    plans: dict[uuid.UUID, DashboardPlan]

    async def load_many(
        self,
        dashboard_ids: Sequence[uuid.UUID],
        cached: Mapping[uuid.UUID, DashboardPlan],
    ) -> dict[uuid.UUID, PlanLookup]:
        """返回大屏计划与重载状态。Args: dashboard_ids, cached。"""
        result: dict[uuid.UUID, PlanLookup] = {}
        for dashboard_id in dashboard_ids:
            plan = self.plans.get(dashboard_id)
            if plan is None:
                result[dashboard_id] = PlanLookup(plan=None, is_reloaded=False)
            elif (
                cached.get(dashboard_id) is not None
                and cached[dashboard_id].row_version == plan.row_version
            ):
                result[dashboard_id] = PlanLookup(
                    plan=cached[dashboard_id], is_reloaded=False
                )
            else:
                result[dashboard_id] = PlanLookup(plan=plan, is_reloaded=True)
        return result


@dataclass
class _StaticTableIndex:
    """返回固定台账标识列表的对账测试替身。"""

    ids: list[uuid.UUID]

    async def live_ids(self) -> list[uuid.UUID]:
        """返回预置台账标识。"""
        return list(self.ids)


def _latest(value: object) -> LatestByCode:
    """构造测试用台账最新状态。Args: value。"""
    return LatestByCode(
        ts=MOMENT,
        values={"kwh": value},
        collect_mode="aggregate",
        collect_interval_ms=300_000,
        is_enabled=True,
        column_keys=frozenset({"kwh"}),
        table_id=TABLE_ID,
        raw_values={"kwh": value},
        computed={},
    )


async def test_latest_cache_roundtrips_and_dirty_invalidates() -> None:
    """验证最新值缓存读写以及标脏时同步清除缓存并写入脏集合。"""
    store = InMemoryCache()
    cache = DatasetLatestCache(store=store)
    dirty = DatasetDirtyLog(sink=store, invalidator=cache)
    snapshot = CachedLatest(
        table_id=TABLE_ID,
        ts=MOMENT,
        raw_values={"kwh": "12.5"},
        computed={},
        collect_mode="aggregate",
        collect_interval_ms=60_000,
        is_enabled=True,
        column_keys=frozenset({"kwh"}),
    )

    await cache.set("energy_hourly", snapshot)
    assert await cache.get("energy_hourly") == snapshot

    await dirty.mark("energy_hourly")
    assert await cache.get("energy_hourly") is None
    assert await store.pop_set("platform:dataset:dirty") == ["energy_hourly"]


async def test_latest_cache_fails_open_when_redis_unavailable() -> None:
    """验证缓存依赖不可用时读写与失效均静默回退而不抛错。"""
    cache = DatasetLatestCache(store=UnavailableCache())
    assert await cache.get("energy_hourly") is None
    await cache.invalidate("energy_hourly")


async def test_dirty_feed_fans_out_single_pop_to_both_lanes() -> None:
    """验证脏信号排空一次后同时供给大屏与台账两条链路消费。"""
    store = InMemoryCache()
    await store.add_to_set("platform:dataset:dirty", "t1", "t2")
    feed = DatasetDirtyFeed(popper=store)

    drained = await feed.drain()
    assert drained == frozenset({"t1", "t2"})
    assert feed.take("dashboard") == frozenset({"t1", "t2"})
    assert feed.take("dataset") == frozenset({"t1", "t2"})
    assert feed.take("dashboard") == frozenset()
    assert await feed.drain() == frozenset()


async def test_dashboard_pushes_datasets_on_first_frame_and_dirty() -> None:
    """验证大屏在首帧与台账标脏时推送标量与变更通知，空闲拍零查库。"""
    store = InMemoryCache()
    feed = DatasetDirtyFeed(popper=store)
    lookup = _FakeDatasetLookup(by_code={"energy_hourly": _latest("10.5")})
    viewer_source = FakeViewerSource(
        rows=[subscription_row(dashboard_topic_of(DASHBOARD_A), uuid.uuid4())]
    )
    realtime = FakeRealtime()
    now_s = 100.0
    publisher = DashboardPublisher(
        plans=_StaticPlanSource(
            {
                DASHBOARD_A: DashboardPlan(
                    row_version=1,
                    node_keys=(),
                    dataset_keys=(DATASET_KEY,),
                )
            }
        ),
        viewers=SubscriptionViewers(source=viewer_source),
        snapshots=FakeSnapshotSource(),
        realtime=realtime,
        options=PublishOptions(max_items=50),
        states=SourceStateSource(FakeHistorySource()),
        datasets=lookup,
        dirty_feed=feed,
        ticker=lambda: now_s,
    )

    await feed.drain()
    await publisher.publish_once()
    assert len(realtime.published) == 1
    first_items = realtime.published[0][1]
    assert first_items[0][KEY_KIND] == KIND_DATASET
    assert first_items[0][KEY_DATASET] == DATASET_KEY
    assert first_items[0]["value"] == "10.5"
    assert len(lookup.asked) == 1

    now_s = 102.0
    await feed.drain()
    await publisher.publish_once()
    assert len(realtime.published) == 1
    assert len(lookup.asked) == 1

    lookup.by_code["energy_hourly"] = _latest("15.0")
    await store.add_to_set("platform:dataset:dirty", "energy_hourly")
    now_s = 104.0
    await feed.drain()
    await publisher.publish_once()
    assert len(realtime.published) == 2
    second_items = realtime.published[1][1]
    kinds = [item[KEY_KIND] for item in second_items]
    assert kinds == [KIND_DATASET, KIND_DATASET_CHANGED]
    assert second_items[0]["value"] == "15.0"
    assert second_items[1][KEY_TABLE_CODE] == "energy_hourly"


async def test_dashboard_skips_read_when_rev_unchanged_and_dedupes() -> None:
    """验证多屏共用点位去重读一次快照且版本号不变时跳过读取。"""
    snapshots = _RevisionSnapshotSource(
        readings={
            POINT_KEY: PointReading(
                value=25.0, timestamp_ms=100, quality="good"
            )
        },
        revs={SOURCE_ID: "1"},
    )
    viewer_source = FakeViewerSource(
        rows=[
            subscription_row(dashboard_topic_of(DASHBOARD_A), uuid.uuid4()),
            subscription_row(dashboard_topic_of(DASHBOARD_B), uuid.uuid4()),
        ]
    )
    realtime = FakeRealtime()
    publisher = DashboardPublisher(
        plans=_StaticPlanSource(
            {
                DASHBOARD_A: DashboardPlan(
                    row_version=1, node_keys=(POINT_KEY,)
                ),
                DASHBOARD_B: DashboardPlan(
                    row_version=1, node_keys=(POINT_KEY,)
                ),
            }
        ),
        viewers=SubscriptionViewers(source=viewer_source),
        snapshots=snapshots,
        realtime=realtime,
        options=PublishOptions(max_items=50),
        states=SourceStateSource(
            FakeHistorySource(
                rows=[{"source_id": str(SOURCE_ID), "state": "online"}]
            )
        ),
    )

    await publisher.publish_once()
    assert snapshots.asked == [(POINT_KEY,)]

    await publisher.publish_once()
    assert snapshots.asked == [(POINT_KEY,)]

    snapshots.revs[SOURCE_ID] = "2"
    snapshots.readings[POINT_KEY] = PointReading(
        value=26.0, timestamp_ms=200, quality="good"
    )
    await publisher.publish_once()
    assert snapshots.asked == [(POINT_KEY,), (POINT_KEY,)]


async def test_new_viewer_receives_direct_unicast_without_rebroadcasting() -> (
    None
):
    """验证已有观众的大屏加入新连接时仅向新连接定向发送全量帧。"""
    sub_a, conn_a = uuid.uuid4(), uuid.uuid4()
    sub_b, conn_b = uuid.uuid4(), uuid.uuid4()
    viewer_source = FakeViewerSource(
        rows=[
            {
                TOPIC_COLUMN: dashboard_topic_of(DASHBOARD_A),
                ID_COLUMN: sub_a,
                CONNECTION_COLUMN: conn_a,
            }
        ]
    )
    realtime = _DirectBatchRealtime()
    publisher = DashboardPublisher(
        plans=_StaticPlanSource(
            {DASHBOARD_A: DashboardPlan(row_version=1, node_keys=(POINT_KEY,))}
        ),
        viewers=SubscriptionViewers(source=viewer_source),
        snapshots=FakeSnapshotSource(
            readings={
                POINT_KEY: PointReading(
                    value=10.0, timestamp_ms=100, quality="good"
                )
            }
        ),
        realtime=realtime,
        options=PublishOptions(max_items=50),
        states=SourceStateSource(
            FakeHistorySource(
                rows=[{"source_id": str(SOURCE_ID), "state": "online"}]
            )
        ),
    )

    await publisher.publish_once()
    assert len(realtime.published) == 1
    assert realtime.direct == []

    viewer_source.rows.append(
        {
            TOPIC_COLUMN: dashboard_topic_of(DASHBOARD_A),
            ID_COLUMN: sub_b,
            CONNECTION_COLUMN: conn_b,
        }
    )
    await publisher.publish_once()
    assert len(realtime.published) == 1
    assert len(realtime.direct) == 1
    assert realtime.direct[0][2] == (conn_b,)


async def test_dataset_event_publisher_and_topic_reconciler() -> None:
    """验证台账主题对账与脏信号驱动的台账变更事件推送。"""
    store = InMemoryCache()
    feed = DatasetDirtyFeed(popper=store)
    realtime = FakeRealtime(known_topics=[dataset_topic_of(uuid.uuid4())])
    reconciler = DatasetTopicReconciler(
        tables=_StaticTableIndex([TABLE_ID]), realtime=realtime
    )
    declared, revoked = await reconciler.reconcile()
    assert (declared, revoked) == (1, 1)
    assert realtime.declared == [
        (dataset_topic_of(TABLE_ID), DATASET_CODE, DATASET_PUBLISHER)
    ]

    watchers = DatasetWatchers(
        source=FakeViewerSource(
            rows=[subscription_row(dataset_topic_of(TABLE_ID), uuid.uuid4())]
        )
    )
    publisher = DatasetEventPublisher(
        lookup=_FakeDatasetLookup(by_code={"energy_hourly": _latest("20")}),
        watchers=watchers,
        dirty=feed,
        realtime=realtime,
    )
    assert (await publisher.publish_once()).items == 0

    await store.add_to_set("platform:dataset:dirty", "energy_hourly")
    await feed.drain()
    report = await publisher.publish_once()
    assert report.items == 1
    assert realtime.published[-1][0] == dataset_topic_of(TABLE_ID)
    assert realtime.published[-1][1] == [
        build_dataset_change_item("energy_hourly", table_id=TABLE_ID, ts=MOMENT)
    ]


def test_build_dataset_items_handles_missing_and_malformed_keys() -> None:
    """验证缺失台账、缺失列与非法键生成统一错误条目。"""
    items = build_dataset_items(
        ["broken", "ds:absent:col", "ds:energy_hourly:missing"],
        {"energy_hourly": _latest("1")},
    )
    assert [item["state"] for item in items] == ["error", "error", "error"]

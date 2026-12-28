"""校验大屏发布器的按需推送、首帧全量、增量更新、状态传播与故障恢复契约。"""

import asyncio
import logging
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

import pytest

from lib.errors import DependencyUnavailable
from platform_server.apps.collect.services import PointReading
from platform_server.apps.collect.services.point_frames import (
    KEY_NODE,
    KEY_STATE,
    KEY_VALUE,
    POINT_STATE_ERROR,
    POINT_STATE_OK,
    POINT_STATE_STALE,
    UNAVAILABLE_REASON,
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
from platform_server.apps.dashboard.services.topics import topic_of
from platform_server.apps.dashboard.services.viewers import (
    SubscriptionViewers,
)
from platform_server.realtime import PublishFrame
from unit.collect_fakes import FakeHistorySource
from unit.publish_fakes import (
    FakeRealtime,
    FakeSnapshotSource,
    FakeViewerSource,
    subscription_row,
)

DASHBOARD = uuid.UUID("0198f0c0-0000-7000-8000-0000000000a1")  # 测试大屏 ID
OTHER_DASHBOARD = uuid.UUID(  # 第二张测试大屏 ID
    "0198f0c0-0000-7000-8000-0000000000a2"
)
# 观看者订阅行 ID
VIEWER = uuid.UUID("0198f0c0-0000-7000-8000-0000000000b1")
# 第二位观看者订阅行 ID
SECOND_VIEWER = uuid.UUID("0198f0c0-0000-7000-8000-0000000000b2")
# 共享连接 ID
CONNECTION = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c1")
SOURCE = "0198f0c0-0000-7000-8000-00000000abcd"  # 测试数据源 ID
OUTLET = f"{SOURCE}:outlet_temp"  # 出口温度点位键
INLET = f"{SOURCE}:inlet_temp"  # 入口温度点位键
NOW_MS = 1_760_000_000_000  # 固定测试时间戳（毫秒）
A_DAY_MS = 86_400_000  # 一天毫秒数


@dataclass
class FakePlanSource:
    """提供预设大屏绑定计划的测试替身。"""

    plans: dict[uuid.UUID, DashboardPlan] = field(
        default_factory=dict[uuid.UUID, DashboardPlan]
    )
    loads: list[uuid.UUID] = field(default_factory=list[uuid.UUID])
    batches: list[tuple[uuid.UUID, ...]] = field(
        default_factory=list[tuple[uuid.UUID, ...]]
    )

    async def load_many(
        self,
        dashboard_ids: Sequence[uuid.UUID],
        cached: Mapping[uuid.UUID, DashboardPlan],
    ) -> dict[uuid.UUID, PlanLookup]:
        """批量查询大屏计划并记录批次。

        Args: dashboard_ids, cached。
        """
        self.batches.append(tuple(dashboard_ids))
        return {
            dashboard_id: self._lookup(dashboard_id, cached.get(dashboard_id))
            for dashboard_id in dashboard_ids
        }

    def _lookup(
        self, dashboard_id: uuid.UUID, cached: DashboardPlan | None
    ) -> PlanLookup:
        """按版本号判断单张大屏计划是否需要重载。

        Args: dashboard_id, cached。
        """
        self.loads.append(dashboard_id)
        plan = self.plans.get(dashboard_id)
        if plan is None:
            return PlanLookup(plan=None, is_reloaded=False)
        if cached is not None and cached.row_version == plan.row_version:
            return PlanLookup(plan=cached, is_reloaded=False)
        return PlanLookup(plan=plan, is_reloaded=True)


def plan_of(*node_keys: str, row_version: int = 1) -> DashboardPlan:
    """构造测试用大屏绑定计划。

    Args: node_keys, row_version。
    """
    return DashboardPlan(row_version=row_version, node_keys=node_keys)


def reading(value: object, *, age_ms: int = 0) -> PointReading:
    """构造测试用点位读数。

    Args: value, age_ms。
    """
    return PointReading(
        value=value, timestamp_ms=NOW_MS - age_ms, quality="good"
    )


@dataclass
class Harness:
    """封装大屏发布器及其测试替身集合。"""

    publisher: DashboardPublisher
    plans: FakePlanSource
    snapshots: FakeSnapshotSource
    realtime: FakeRealtime
    source: FakeViewerSource

    def watch(self, *pairs: tuple[uuid.UUID, uuid.UUID]) -> None:
        """设置当前大屏与订阅行的观看关系。

        Args: pairs（大屏 ID 与订阅行 ID 元组列表）。
        """
        self.source.rows = [
            subscription_row(topic_of(dashboard_id), subscription_id)
            for dashboard_id, subscription_id in pairs
        ]

    def frames(self) -> list[list[dict[str, object]]]:
        """返回已推送帧的条目列表集合。"""
        return [items for _topic, items, _trace in self.realtime.published]

    def node_keys(self) -> list[list[str]]:
        """返回各已推送帧中的点位键列表。"""
        return [
            [str(item[KEY_NODE]) for item in items] for items in self.frames()
        ]


def build_harness(
    *,
    readings: dict[str, PointReading] | None = None,
    max_items: int = 100,
    state_history: FakeHistorySource | None = None,
) -> Harness:
    """装配大屏发布器测试环境。

    Args: readings, max_items, state_history。
    """
    plans = FakePlanSource(plans={DASHBOARD: plan_of(OUTLET, INLET)})
    snapshots = FakeSnapshotSource(readings=dict(readings or {}))
    realtime = FakeRealtime()
    source = FakeViewerSource()
    publisher = DashboardPublisher(
        plans=plans,
        viewers=SubscriptionViewers(source=source),
        snapshots=snapshots,
        realtime=realtime,
        options=PublishOptions(max_items=max_items),
        states=SourceStateSource(
            state_history
            or FakeHistorySource(
                rows=[{"source_id": SOURCE, "state": "online"}]
            )
        ),
    )
    return Harness(
        publisher=publisher,
        plans=plans,
        snapshots=snapshots,
        realtime=realtime,
        source=source,
    )


async def test_a_dashboard_nobody_watches_is_never_pushed() -> None:
    """验证无人观看的大屏不会触发推送。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    report = await harness.publisher.publish_once()
    assert harness.realtime.published == []
    assert report.dashboards == 0


async def test_the_first_frame_carries_every_bound_point() -> None:
    """验证首帧推送包含全部绑定点位。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    assert harness.node_keys() == [[OUTLET, INLET]]
    assert harness.realtime.published[0][0] == topic_of(DASHBOARD)


async def test_the_next_tick_pushes_only_what_changed() -> None:
    """验证后续周期仅推送发生变化的点位。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    harness.snapshots.readings[OUTLET] = reading(22.0)
    await harness.publisher.publish_once()
    assert harness.node_keys()[1] == [OUTLET]


async def test_an_offline_source_pushes_stale_dashboard_values() -> None:
    """验证数据源离线时推送陈旧状态且恢复在线后切回正常状态。"""
    history = FakeHistorySource(rows=[{"source_id": SOURCE, "state": "online"}])
    harness = build_harness(
        readings={OUTLET: reading(21.5)}, state_history=history
    )
    harness.watch((DASHBOARD, VIEWER), (OTHER_DASHBOARD, SECOND_VIEWER))
    harness.plans.plans[OTHER_DASHBOARD] = plan_of(OUTLET)
    await harness.publisher.publish_once()
    assert harness.frames()[0][0][KEY_STATE] == POINT_STATE_OK

    history.rows[0]["state"] = "offline"
    await harness.publisher.publish_once()
    assert len(harness.frames()) == 4
    for frame in harness.frames()[2:]:
        assert len(frame) == 1
        assert frame[0][KEY_STATE] == POINT_STATE_STALE
        assert frame[0][KEY_VALUE] == 21.5
    assert [query[1]["source_ids"] for query in history.queries] == [
        [SOURCE],
        [SOURCE],
    ]

    history.rows[0]["state"] = "online"
    await harness.publisher.publish_once()
    assert len(harness.frames()) == 6
    assert harness.frames()[-1][0][KEY_STATE] == POINT_STATE_OK


async def test_a_tick_with_nothing_new_pushes_nothing() -> None:
    """验证无新变化时不发送任何帧。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    report = await harness.publisher.publish_once()
    assert len(harness.frames()) == 1
    assert report.items == 0


async def test_a_new_viewer_gets_a_full_frame_of_its_own() -> None:
    """验证新增观看者时会推送全量帧。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    harness.watch((DASHBOARD, VIEWER), (DASHBOARD, SECOND_VIEWER))
    await harness.publisher.publish_once()
    assert harness.node_keys() == [[OUTLET, INLET], [OUTLET, INLET]]


async def test_swapping_one_viewer_for_another_still_counts_as_new() -> None:
    """验证观看者数量不变但订阅更换时仍推送全量帧。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    harness.watch((DASHBOARD, SECOND_VIEWER))
    await harness.publisher.publish_once()
    assert len(harness.frames()) == 2


async def test_a_remount_on_the_same_connection_gets_a_full_frame() -> None:
    """验证同一连接重新订阅更换订阅行时会定向收到全量帧。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.source.rows = [
        {
            "topic": topic_of(DASHBOARD),
            "id": VIEWER,
            "connection_id": CONNECTION,
        }
    ]
    await harness.publisher.publish_once()
    harness.source.rows = [
        {
            "topic": topic_of(DASHBOARD),
            "id": SECOND_VIEWER,
            "connection_id": CONNECTION,
        }
    ]
    await harness.publisher.publish_once()
    assert harness.node_keys() == [[OUTLET, INLET]]
    assert len(harness.realtime.direct) == 1
    assert harness.realtime.direct[0][2] == (CONNECTION,)
    assert [str(item[KEY_NODE]) for item in harness.realtime.direct[0][1]] == [
        OUTLET,
        INLET,
    ]


async def test_a_changed_binding_plan_forces_a_full_frame() -> None:
    """验证绑定计划版本变化后会重新推送全量帧。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    harness.plans.plans[DASHBOARD] = plan_of(OUTLET, INLET, row_version=2)
    await harness.publisher.publish_once()
    assert harness.node_keys() == [[OUTLET, INLET], [OUTLET, INLET]]


async def test_a_dashboard_without_realtime_bindings_is_skipped() -> None:
    """验证没有实时绑定点位的大屏会被跳过。"""
    harness = build_harness()
    harness.plans.plans[DASHBOARD] = plan_of()
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    assert harness.realtime.published == []


async def test_a_deleted_dashboard_is_pushed_nothing_and_forgotten() -> None:
    """验证已删除的大屏不再推送数据。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    del harness.plans.plans[DASHBOARD]
    await harness.publisher.publish_once()
    assert len(harness.frames()) == 1


async def test_a_non_finite_point_warns_once_not_every_tick(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证非有限数值点位仅记录一次告警。

    Args: caplog。
    """
    harness = build_harness(readings={OUTLET: reading(float("nan"))})
    harness.watch((DASHBOARD, VIEWER))
    with caplog.at_level(logging.WARNING):
        await harness.publisher.publish_once()
        await harness.publisher.publish_once()
    assert caplog.messages.count("point_value_non_finite") == 1


async def test_a_point_without_a_snapshot_is_pushed_as_unreadable() -> None:
    """验证缺失快照的点位按错误状态推送。"""
    harness = build_harness()
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    states = [item[KEY_STATE] for item in harness.frames()[0]]
    assert states == [POINT_STATE_ERROR, POINT_STATE_ERROR]


async def test_a_value_that_has_not_changed_all_day_is_pushed_as_normal() -> (
    None
):
    """验证长时间未变化但数据源在线的点位仍按正常状态推送。"""
    harness = build_harness(readings={OUTLET: reading(21.5, age_ms=A_DAY_MS)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    first = harness.frames()[0][0]
    assert first[KEY_STATE] == POINT_STATE_OK
    assert first[KEY_VALUE] == 21.5


async def test_an_unreadable_snapshot_store_is_reported_not_hidden() -> None:
    """验证快照存储不可用时推送错误状态与不可用原因。"""
    harness = build_harness()
    harness.snapshots.failure = DependencyUnavailable("Redis 挂了")
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    assert [item[KEY_STATE] for item in harness.frames()[0]] == [
        POINT_STATE_ERROR,
        POINT_STATE_ERROR,
    ]
    assert harness.frames()[0][0]["errorMessage"] == UNAVAILABLE_REASON


async def test_a_dropped_frame_is_pushed_again_next_tick() -> None:
    """验证推送失败的帧会在下一周期重推。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    harness.realtime.is_reachable = False
    await harness.publisher.publish_once()
    harness.realtime.is_reachable = True
    await harness.publisher.publish_once()
    assert harness.node_keys()[1] == [OUTLET, INLET]


async def test_an_oversized_frame_is_sharded_by_the_sender() -> None:
    """验证超大批次会按单帧上限分片发送。"""
    harness = build_harness(readings={OUTLET: reading(21.5)}, max_items=1)
    harness.watch((DASHBOARD, VIEWER))
    report = await harness.publisher.publish_once()
    assert harness.node_keys() == [[OUTLET], [INLET]]
    assert report.items == 2


async def test_failed_multi_shard_batch_is_dropped_and_retried() -> None:
    """验证多分片批量发送失败时整批不计入已发送并在恢复后补推。"""
    harness = build_harness(readings={OUTLET: reading(21.5)}, max_items=1)
    harness.watch((DASHBOARD, VIEWER))
    harness.realtime.is_reachable = False
    report = await harness.publisher.publish_once()
    assert len(harness.realtime.batches) == 1
    assert len(harness.realtime.batches[0]) == 2
    assert report.items == 0

    harness.realtime.is_reachable = True
    retry_report = await harness.publisher.publish_once()
    assert retry_report.items == 2
    assert len(harness.realtime.batches) == 2


async def test_multi_shard_direct_unicast_batches_targeted_frames() -> None:
    """验证新增连接触发多分片定向补发时批量携带目标连接且不重广播。"""
    second_connection = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c2")
    harness = build_harness(readings={OUTLET: reading(21.5)}, max_items=1)
    harness.source.rows = [
        {
            "topic": topic_of(DASHBOARD),
            "id": VIEWER,
            "connection_id": CONNECTION,
        }
    ]
    await harness.publisher.publish_once()
    assert len(harness.realtime.batches) == 1
    assert harness.realtime.direct == []

    harness.source.rows.append(
        {
            "topic": topic_of(DASHBOARD),
            "id": SECOND_VIEWER,
            "connection_id": second_connection,
        }
    )
    harness.snapshots.readings[OUTLET] = reading(23.0)
    await harness.publisher.publish_once()
    assert len(harness.realtime.batches) == 2
    assert [
        frame.target_connections for frame in harness.realtime.batches[1]
    ] == [
        (second_connection,),
        (second_connection,),
    ]
    assert len(harness.realtime.direct) == 2
    assert harness.node_keys()[-1] == [OUTLET]


async def test_every_frame_carries_a_traceparent() -> None:
    """验证推送的每一帧都携带链路追踪标识。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    _topic, _items, traceparent = harness.realtime.published[0]
    assert traceparent is not None
    assert traceparent.startswith("00-")


async def test_two_watched_dashboards_are_pushed_on_their_own_topics() -> None:
    """验证多张被观看大屏分别推送至各自主题。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.plans.plans[OTHER_DASHBOARD] = plan_of(OUTLET)
    harness.watch((DASHBOARD, VIEWER), (OTHER_DASHBOARD, SECOND_VIEWER))
    report = await harness.publisher.publish_once()
    topics = {topic for topic, _items, _trace in harness.realtime.published}
    assert topics == {topic_of(DASHBOARD), topic_of(OTHER_DASHBOARD)}
    assert report.dashboards == 2


async def test_the_snapshot_read_asks_only_for_the_bound_points() -> None:
    """验证快照读取仅请求大屏实际绑定的点位。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    assert harness.snapshots.asked == [(OUTLET, INLET)]


async def test_losing_the_lease_drops_what_we_believed_the_client_had() -> None:
    """验证清空缓存状态后下一周期重新推送全量帧。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    harness.publisher.forget_all()
    await harness.publisher.publish_once()
    assert harness.node_keys() == [[OUTLET, INLET], [OUTLET, INLET]]


async def test_an_unreadable_subscription_table_stops_the_tick() -> None:
    """验证订阅表不可读时中止本轮推送并抛出异常。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    harness.source.failure = DependencyUnavailable("订阅表读不了")
    raised: list[str] = []
    try:
        await harness.publisher.publish_once()
    except DependencyUnavailable:
        raised.append("stopped")
    assert raised == ["stopped"]
    assert harness.realtime.published == []


async def test_a_dashboard_left_alone_is_forgotten() -> None:
    """验证无人观看的大屏状态会被清理并在重新观看时推送全量帧。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    harness.watch()
    await harness.publisher.publish_once()
    harness.watch((DASHBOARD, VIEWER))
    await harness.publisher.publish_once()
    assert harness.node_keys() == [[OUTLET, INLET], [OUTLET, INLET]]


async def test_one_tick_asks_the_plan_source_one_batch() -> None:
    """验证单次发布周期仅向计划源发起一次批量查询。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.plans.plans[OTHER_DASHBOARD] = plan_of(OUTLET)
    harness.watch((DASHBOARD, VIEWER), (OTHER_DASHBOARD, SECOND_VIEWER))

    await harness.publisher.publish_once()

    assert len(harness.plans.batches) == 1
    assert set(harness.plans.batches[0]) == {DASHBOARD, OTHER_DASHBOARD}


async def test_a_tick_with_nobody_watching_asks_for_an_empty_batch() -> None:
    """验证无人观看时向计划源请求空批次。"""
    harness = build_harness(readings={OUTLET: reading(21.5)})
    await harness.publisher.publish_once()
    assert harness.plans.batches == [()]


class _SlowScreens:
    """模拟慢速与健康大屏并发推送的测试替身。"""

    def __init__(self, screens: list[uuid.UUID]) -> None:
        """初始化慢屏集合与同步信号。

        Args: screens。
        """
        self.slow = {topic_of(screen) for screen in screens[:6]}
        self.started: list[str] = []
        self.sent: set[str] = set()
        self.wave = asyncio.Event()
        self.release = asyncio.Event()
        self.in_flight = 0
        self.peak = 0

    async def publish(
        self,
        *,
        topic: str,
        items: list[dict[str, Any]],
        traceparent: str | None = None,
        target_connections: Sequence[uuid.UUID] | None = None,
    ) -> bool:
        """记录并发发布并在慢屏主题上等待释放信号。

        Args: topic, items, traceparent, target_connections。
        """
        del target_connections
        assert items
        assert traceparent
        self.started.append(topic)
        self.in_flight += 1
        self.peak = max(self.peak, self.in_flight)
        if self.in_flight == 3:
            self.wave.set()
        try:
            if topic in self.slow:
                await self.release.wait()
            self.sent.add(topic)
            return True
        finally:
            self.in_flight -= 1

    async def publish_batch(
        self,
        frames: Sequence[PublishFrame],
        *,
        traceparent: str | None = None,
    ) -> bool:
        """按帧转发批量发布请求以模拟慢屏并发行为。

        Args: frames, traceparent。
        """
        for frame in frames:
            if not await self.publish(
                topic=frame.topic,
                items=frame.items,
                traceparent=traceparent,
                target_connections=frame.target_connections,
            ):
                return False
        return True


def _nine_screens() -> tuple[DashboardPublisher, list[uuid.UUID], _SlowScreens]:
    """装配九张大屏及并发慢屏替身。"""
    screens = [uuid.UUID(int=i) for i in range(1, 10)]
    harness = build_harness(readings={OUTLET: reading(21.5)})
    harness.watch(*[(screen, screen) for screen in screens])
    for screen in screens:
        harness.plans.plans[screen] = plan_of(OUTLET)
    realtime = _SlowScreens(screens)
    harness.publisher.realtime = realtime
    return harness.publisher, screens, realtime


async def test_slow_screens_do_not_block_the_three_healthy_tail_screens() -> (
    None
):
    """验证慢屏不会阻塞后续健康大屏的并发推送。"""
    publisher, screens, realtime = _nine_screens()
    task = asyncio.create_task(publisher.publish_once())
    try:
        await asyncio.wait_for(realtime.wave.wait(), timeout=1)
        realtime.release.set()
        report = await asyncio.wait_for(task, timeout=1)
        assert report.items == 9
        assert {topic_of(screen) for screen in screens[-3:]} <= realtime.sent
        assert realtime.peak == 3
    finally:
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def test_cancelled_round_drains_senders_and_advances_cursor() -> None:
    """验证取消本轮推送后会回收在途发送并推进下一轮起始游标。"""
    publisher, screens, realtime = _nine_screens()
    first = asyncio.create_task(publisher.publish_once())
    try:
        await asyncio.wait_for(realtime.wave.wait(), timeout=1)
    finally:
        first.cancel()
        await asyncio.gather(first, return_exceptions=True)
    assert realtime.in_flight == 0

    publisher.forget_all()
    realtime.wave.clear()
    second = asyncio.create_task(publisher.publish_once())
    try:
        await asyncio.wait_for(realtime.wave.wait(), timeout=1)
        assert realtime.started[3:6] == [
            topic_of(screen) for screen in screens[3:6]
        ]
        realtime.release.set()
        await asyncio.wait_for(second, timeout=1)
    finally:
        if not second.done():
            second.cancel()
            await asyncio.gather(second, return_exceptions=True)

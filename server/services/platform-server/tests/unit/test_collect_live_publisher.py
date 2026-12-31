"""采集配置页实时推送发布器的推送范围、全量补发、分批与故障处理契约测试。"""

import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import pytest

from lib.errors import DependencyUnavailable
from platform_server.apps.collect.errors import HistoryUnavailable
from platform_server.apps.collect.services.live_plan import LivePlan
from platform_server.apps.collect.services.live_publisher import (
    LIVE_HEARTBEAT_S,
    LiveOptions,
    SourceLivePublisher,
)
from platform_server.apps.collect.services.snapshot_source import (
    PointReading,
    SnapshotRevisions,
)
from platform_server.apps.collect.services.state_source import SourceStateSource
from platform_server.apps.collect.services.topics import topic_of
from platform_server.apps.collect.services.watchers import SubscriptionWatchers
from platform_server.realtime import PublishFrame
from unit.collect_fakes import FakeHistorySource
from unit.publish_fakes import (
    FakeRealtime,
    FakeSnapshotSource,
    FakeViewerSource,
    subscription_row,
)

SOURCE_ID = uuid.UUID("0199a000-0000-7000-8000-00000000000a")  # 测试数据源 ID
SUBSCRIPTION_1 = uuid.UUID("0199b000-0000-7000-8000-000000000001")  # 订阅标识一
SUBSCRIPTION_2 = uuid.UUID("0199b000-0000-7000-8000-000000000002")  # 订阅标识二
KEY_A = f"{SOURCE_ID}:temp"  # 测试点位键 A
KEY_B = f"{SOURCE_ID}:flow"  # 测试点位键 B
NOW_MS = 1_700_000_000_000  # 固定测试时间戳（毫秒）


@dataclass
class FakeLivePlanSource:
    """点位清单查询。用例直接给清单，不打库。"""

    plan: LivePlan | None = None
    calls: int = 0

    async def load(
        self, source_id: uuid.UUID, *, batch_size: int
    ) -> LivePlan | None:
        """返回预置的点位清单并记录调用次数。

        Args: source_id, batch_size。
        """
        del source_id, batch_size
        self.calls += 1
        return self.plan


@dataclass
class FakeTicker:
    """可拨的单调时钟，秒。"""

    now_s: float = 0.0

    def __call__(self) -> float:
        """返回当前模拟单调时间（秒）。"""
        return self.now_s


@dataclass
class Harness:
    """一套装好的发布器与它的假件。"""

    publisher: SourceLivePublisher
    plans: FakeLivePlanSource
    snapshots: FakeSnapshotSource
    realtime: FakeRealtime
    viewers: FakeViewerSource
    ticker: FakeTicker
    state_history: FakeHistorySource


def reading(value: object, *, at_ms: int = NOW_MS) -> PointReading:
    """一条好读数。

    Args: value, at_ms。
    """
    return PointReading(value=value, timestamp_ms=at_ms, quality="good")


def build_harness(
    *,
    node_keys: tuple[str, ...] = (KEY_A, KEY_B),
    subscriptions: tuple[uuid.UUID, ...] = (SUBSCRIPTION_1,),
    max_items: int = 200,
    plan_ttl_s: float = 10.0,
    batch_points: int = 1000,
) -> Harness:
    """装一套发布器。

    Args: node_keys, subscriptions, max_items, plan_ttl_s, batch_points。
    """
    snapshots = FakeSnapshotSource(
        readings={key: reading(1.0) for key in node_keys}
    )
    plans = FakeLivePlanSource(plan=LivePlan(node_keys=node_keys))
    viewers = FakeViewerSource(
        rows=[
            subscription_row(topic_of(SOURCE_ID), subscription_id)
            for subscription_id in subscriptions
        ]
    )
    realtime = FakeRealtime()
    ticker = FakeTicker()
    state_history = FakeHistorySource(
        rows=[{"source_id": SOURCE_ID, "state": "online"}]
    )
    publisher = SourceLivePublisher(
        plans=plans,
        watchers=SubscriptionWatchers(source=viewers),
        snapshots=snapshots,
        realtime=realtime,
        options=LiveOptions(
            max_items=max_items,
            batch_points=batch_points,
            plan_ttl_s=plan_ttl_s,
        ),
        states=SourceStateSource(state_history),
        ticker=ticker,
    )
    return Harness(
        publisher=publisher,
        plans=plans,
        snapshots=snapshots,
        realtime=realtime,
        viewers=viewers,
        ticker=ticker,
        state_history=state_history,
    )


async def test_nobody_watching_means_nothing_is_pushed() -> None:
    """验证没有观看者时不发布任何实时数据。"""
    harness = build_harness(subscriptions=())
    report = await harness.publisher.publish_once()
    assert (report.sources, report.items) == (0, 0)
    assert harness.realtime.published == []


async def test_a_non_finite_point_warns_once_across_heartbeats(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证非有限数值点位在跨心跳重复推送时仅记录一次告警。

    Args: caplog。
    """
    harness = build_harness()
    harness.snapshots.readings[KEY_A] = reading(float("inf"))
    with caplog.at_level(logging.WARNING):
        await harness.publisher.publish_once()
        harness.ticker.now_s = LIVE_HEARTBEAT_S
        await harness.publisher.publish_once()
    assert len(harness.realtime.published) == 2
    assert caplog.messages.count("point_value_non_finite") == 1


async def test_a_new_watcher_gets_the_whole_list_at_once() -> None:
    """验证新订阅观看者首次发布时接收完整点位列表。"""
    harness = build_harness()
    await harness.publisher.publish_once()
    topic, items, _ = harness.realtime.published[0]
    assert topic == topic_of(SOURCE_ID)
    assert {item["nodeKey"] for item in items} == {KEY_A, KEY_B}


async def test_an_unchanged_second_tick_pushes_nothing() -> None:
    """验证数据未变化且未到心跳时第二拍不重复推送。"""
    harness = build_harness()
    await harness.publisher.publish_once()
    await harness.publisher.publish_once()
    assert len(harness.realtime.published) == 1


async def test_missing_source_status_does_not_publish_a_normal_reading() -> (
    None
):
    """验证数据源运行态不可读时将读数标记为 stale 且恢复后回到 ok。"""
    harness = build_harness(batch_points=1)
    harness.state_history.failure = HistoryUnavailable("运行态读失败")
    await harness.publisher.publish_once()
    for item in harness.realtime.published[0][1]:
        assert item["state"] == "stale"
        assert item["value"] == 1.0
        assert item["timestampMs"] == NOW_MS
    assert len(harness.state_history.queries) == 1

    harness.state_history.failure = None
    await harness.publisher.publish_once()
    assert all(
        item["state"] == "ok" for item in harness.realtime.published[1][1]
    )


async def test_only_the_changed_point_goes_out_on_the_next_tick() -> None:
    """验证后续发布周期仅推送发生变化的点位。"""
    harness = build_harness()
    await harness.publisher.publish_once()
    harness.snapshots.readings[KEY_A] = reading(2.0)
    await harness.publisher.publish_once()
    _, items, _ = harness.realtime.published[1]
    assert [item["nodeKey"] for item in items] == [KEY_A]


async def test_a_second_watcher_gets_a_full_frame_too() -> None:
    """验证新增第二个观看者时触发全量帧推送。"""
    harness = build_harness()
    await harness.publisher.publish_once()
    harness.viewers.rows.append(
        subscription_row(topic_of(SOURCE_ID), SUBSCRIPTION_2)
    )
    await harness.publisher.publish_once()
    _, items, _ = harness.realtime.published[1]
    assert len(items) == 2


async def test_a_remount_on_the_same_connection_gets_a_full_frame() -> None:
    """验证订阅标识变更后重新挂载的观看者接收全量帧。"""
    harness = build_harness()
    await harness.publisher.publish_once()
    harness.viewers.rows = [
        subscription_row(topic_of(SOURCE_ID), SUBSCRIPTION_2)
    ]
    await harness.publisher.publish_once()
    _, items, _ = harness.realtime.published[1]
    assert len(items) == 2


async def test_a_new_point_arrives_as_a_full_frame() -> None:
    """验证点位清单新增点位后触发全量帧推送。"""
    harness = build_harness(node_keys=(KEY_A,), plan_ttl_s=0.0)
    await harness.publisher.publish_once()
    harness.plans.plan = LivePlan(node_keys=(KEY_A, KEY_B))
    harness.snapshots.readings[KEY_B] = reading(3.0)
    await harness.publisher.publish_once()
    _, items, _ = harness.realtime.published[1]
    assert {item["nodeKey"] for item in items} == {KEY_A, KEY_B}


async def test_the_list_is_not_reread_before_its_ttl() -> None:
    """验证点位清单在缓存有效期到期前不重复读取。"""
    harness = build_harness(plan_ttl_s=10.0)
    await harness.publisher.publish_once()
    await harness.publisher.publish_once()
    assert harness.plans.calls == 1


async def test_the_list_is_reread_once_the_ttl_is_up() -> None:
    """验证点位清单超过缓存有效期后重新读取。"""
    harness = build_harness(plan_ttl_s=10.0)
    await harness.publisher.publish_once()
    harness.ticker.now_s = 10.0
    await harness.publisher.publish_once()
    assert harness.plans.calls == 2


async def test_rereading_an_unchanged_list_does_not_repush_everything() -> None:
    """验证重读未变化的点位清单不会重复推送全量数据。"""
    harness = build_harness(plan_ttl_s=10.0)
    await harness.publisher.publish_once()
    harness.ticker.now_s = 10.0
    await harness.publisher.publish_once()
    assert len(harness.realtime.published) == 1


async def test_a_deleted_source_stops_being_pushed() -> None:
    """验证数据源不存在时停止推送。"""
    harness = build_harness(plan_ttl_s=0.0)
    harness.plans.plan = None
    await harness.publisher.publish_once()
    assert harness.realtime.published == []


async def test_an_unreadable_snapshot_marks_the_whole_batch_as_missing() -> (
    None
):
    """验证快照源不可达时将整批点位标记为 error。"""
    harness = build_harness()
    harness.snapshots.failure = DependencyUnavailable("Redis 不可达")
    await harness.publisher.publish_once()
    _, items, _ = harness.realtime.published[0]
    assert {item["state"] for item in items} == {"error"}


async def test_a_dropped_shard_is_not_recorded_as_sent() -> None:
    """验证发送失败的分片不会计为已发送并在恢复后补推。"""
    harness = build_harness()
    harness.realtime.is_reachable = False
    await harness.publisher.publish_once()
    harness.realtime.is_reachable = True
    await harness.publisher.publish_once()
    _, items, _ = harness.realtime.published[1]
    assert len(items) == 2


async def test_a_long_list_is_sharded_by_the_publisher() -> None:
    """验证点位数量超过上限时发布器按上限拆分为多片推送。"""
    harness = build_harness(max_items=1)
    await harness.publisher.publish_once()
    assert [len(items) for _, items, _ in harness.realtime.published] == [1, 1]


async def test_losing_the_lease_forces_a_full_frame_next_time() -> None:
    """验证清空缓存状态后下次发布重新推送全量帧。"""
    harness = build_harness()
    await harness.publisher.publish_once()
    harness.publisher.forget_all()
    await harness.publisher.publish_once()
    _, items, _ = harness.realtime.published[1]
    assert len(items) == 2


async def test_heartbeat_republishes_unchanged_points() -> None:
    """验证到达心跳周期后重新推送未变化的点位。"""
    harness = build_harness()
    await harness.publisher.publish_once()
    harness.ticker.now_s = LIVE_HEARTBEAT_S
    report = await harness.publisher.publish_once()
    assert report.items == 2
    assert len(harness.realtime.published) == 2
    assert harness.realtime.published[-1][1][0]["timestampMs"] == NOW_MS


async def test_snapshot_reads_cover_the_whole_source_in_bounded_batches() -> (
    None
):
    """验证大规模点位快照按批次上限完整读取并推送。"""
    node_keys = tuple(f"{SOURCE_ID}:point-{index:04d}" for index in range(1119))
    harness = build_harness(node_keys=node_keys)

    report = await harness.publisher.publish_once()

    assert [len(batch) for batch in harness.snapshots.asked] == [1000, 119]
    assert report.items == 1119
    assert harness.realtime.published[-1][1][-1]["nodeKey"] == node_keys[-1]


async def test_heartbeat_refreshes_the_tail_of_a_large_source() -> None:
    """验证心跳推送会完整刷新大规模点位末尾批次。"""
    node_keys = tuple(f"{SOURCE_ID}:point-{index:04d}" for index in range(1119))
    harness = build_harness(node_keys=node_keys)
    await harness.publisher.publish_once()
    harness.ticker.now_s = LIVE_HEARTBEAT_S

    report = await harness.publisher.publish_once()

    assert report.items == 1119
    assert [len(batch) for batch in harness.snapshots.asked] == [
        1000,
        119,
        1000,
        119,
    ]
    assert harness.realtime.published[-1][1][-1]["nodeKey"] == node_keys[-1]


@dataclass
class PartlyUnavailableSnapshots(FakeSnapshotSource):
    """第二个点位的快照不可读，其余读数照常可用。"""

    async def read(self, node_keys: Sequence[str]) -> dict[str, PointReading]:
        """读取指定点位快照并在包含目标点位时抛出不可用异常。

        Args: node_keys。
        """
        if KEY_B in node_keys:
            raise DependencyUnavailable("Redis 暂时不可达")
        return await super().read(node_keys)


async def test_a_failed_read_batch_keeps_other_batches_available() -> None:
    """验证单个读取批次失败不影响其他批次点位正常推送。"""
    harness = build_harness(batch_points=1)
    harness.publisher.snapshots = PartlyUnavailableSnapshots(
        readings=harness.snapshots.readings
    )

    await harness.publisher.publish_once()

    _, items, _ = harness.realtime.published[0]
    assert [(item["nodeKey"], item["state"]) for item in items] == [
        (KEY_A, "ok"),
        (KEY_B, "error"),
    ]


@pytest.mark.parametrize("batch_points", [0, -1], ids=["zero", "negative"])
def test_read_batches_must_have_a_positive_size(batch_points: int) -> None:
    """验证读取批大小必须为正数。

    Args: batch_points。
    """
    with pytest.raises(ValueError, match="批大小必须大于零"):
        LiveOptions(max_items=200, batch_points=batch_points, plan_ttl_s=10.0)


async def test_live_publisher_skips_read_when_revisions_unchanged() -> None:
    """验证数据源快照版本号与在线状态未变时跳过快照读取。"""

    class _RevisionSnapshots(FakeSnapshotSource):
        """支持返回可配置版本号的假快照源。"""

        def __init__(self, readings: dict[str, PointReading], rev: str) -> None:
            """初始化读数与版本号。Args: readings, rev。"""
            super().__init__(readings=readings)
            self.rev = rev

        async def revisions(
            self, source_ids: Sequence[uuid.UUID]
        ) -> SnapshotRevisions:
            """返回固定租约与按源版本号映射。Args: source_ids。"""
            return SnapshotRevisions(
                lease_token="lease-1",
                by_source=dict.fromkeys(source_ids, self.rev),
            )

    harness = build_harness()
    rev_snapshots = _RevisionSnapshots(
        readings=dict(harness.snapshots.readings), rev="1"
    )
    harness.publisher.snapshots = rev_snapshots

    await harness.publisher.publish_once()
    assert len(rev_snapshots.asked) == 1
    await harness.publisher.publish_once()
    assert len(rev_snapshots.asked) == 1
    assert len(harness.realtime.published) == 1

    rev_snapshots.rev = "2"
    rev_snapshots.readings[KEY_A] = reading(9.0)
    await harness.publisher.publish_once()
    assert len(rev_snapshots.asked) == 2
    assert len(harness.realtime.published) == 2


async def test_live_publisher_batches_multi_shard_frames_and_handles_drop() -> (
    None
):
    """验证多分片推送优先走批量接口，且失败时不记录已发送状态。"""

    class _BatchRealtime:
        """同时支持单条与批量接口的假实时推送端。"""

        def __init__(self, *, should_succeed: bool) -> None:
            """初始化推送结果控制标志。Args: should_succeed。"""
            self.should_succeed = should_succeed
            self.batches: list[list[PublishFrame]] = []

        async def publish(
            self,
            *,
            topic: str,
            items: list[dict[str, Any]],
            traceparent: str | None = None,
            target_connections: Sequence[uuid.UUID] | None = None,
        ) -> bool:
            """单条推送不应在多分片时触发。

            Args: topic, items, traceparent, target_connections。
            """
            del items, traceparent, target_connections
            raise AssertionError(f"unexpected single publish {topic}")

        async def publish_batch(
            self,
            frames: Sequence[PublishFrame],
            *,
            traceparent: str | None = None,
        ) -> bool:
            """记录批量分片并返回预设结果。Args: frames, traceparent。"""
            del traceparent
            self.batches.append(list(frames))
            return self.should_succeed

    harness = build_harness(max_items=1)
    failing = _BatchRealtime(should_succeed=False)
    harness.publisher.realtime = failing
    report = await harness.publisher.publish_once()
    assert report.items == 0
    assert len(failing.batches) == 1
    assert len(failing.batches[0]) == 2

    succeeding = _BatchRealtime(should_succeed=True)
    harness.publisher.realtime = succeeding
    report = await harness.publisher.publish_once()
    assert report.items == 2
    assert len(succeeding.batches) == 1
    assert len(succeeding.batches[0]) == 2

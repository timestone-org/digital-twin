"""验证归档心跳补发、时钟锚定、在线状态与计划变更下的补行契约。

设计背景见 COLLECT_DESIGN.md §4.3。
"""

from collections.abc import Mapping, Sequence
from typing import Any
from uuid import UUID

import pytest

from collector_server.apps.collect.archive.buffer import (
    ArchiveBuffer,
    ArchiveOptions,
)
from collectwire import CollectPlan, PlanPoint, PlanSource

SOURCE_ID = UUID("0192f000-0000-7000-8000-000000000001")  # 测试数据源标识
TS_MS = 1_767_323_045_000  # 测试固定毫秒时间戳
HEARTBEAT_MS = 2_000  # 测试心跳周期毫秒数
OPTIONS = ArchiveOptions(  # 默认归档缓冲配置
    flush_interval_ms=300, max_rows=100, batch_rows=10, stream_maxlen=1000
)


class FakeClock:
    """提供可手动推进的测试毫秒时钟。"""

    def __init__(self, now_ms: int) -> None:
        """初始化当前模拟时间戳。

        Args: now_ms。
        """
        self.now_ms = now_ms

    def __call__(self) -> int:
        """返回当前模拟毫秒时间戳。"""
        return self.now_ms

    def advance(self, delta_ms: int) -> None:
        """按指定毫秒数推进时钟。

        Args: delta_ms。
        """
        self.now_ms += delta_ms


class FakeLiveness:
    """模拟数据源在线与订阅状态查询接口。"""

    def __init__(
        self,
        *,
        subscribing: Sequence[UUID] = (),
        polling: Sequence[UUID] = (),
    ) -> None:
        """初始化处于订阅或轮询状态的数据源集合。

        Args: subscribing, polling。
        """
        self.subscribing = set(subscribing)
        self.online = set(subscribing) | set(polling)

    def is_online(self, source_id: UUID) -> bool:
        """判断指定数据源当前是否在线。

        Args: source_id。
        """
        return source_id in self.online

    def is_subscribing(self, source_id: UUID) -> bool:
        """判断指定数据源当前是否处于订阅模式。

        Args: source_id。
        """
        return source_id in self.subscribing

    def go_offline(self, source_id: UUID) -> None:
        """将指定数据源标记为离线。

        Args: source_id。
        """
        self.online.discard(source_id)
        self.subscribing.discard(source_id)

    def come_back(self, source_id: UUID) -> None:
        """将指定数据源恢复为在线订阅模式。

        Args: source_id。
        """
        self.online.add(source_id)
        self.subscribing.add(source_id)


def _subscribing(*source_ids: UUID) -> FakeLiveness:
    """构造指定数据源均处于在线订阅状态的假件。

    Args: *source_ids。
    """
    return FakeLiveness(subscribing=source_ids)


def _payloads(archive_stream: Any) -> list[Mapping[str, object]]:
    """按写入顺序展开归档流中的全部行载荷。

    Args: archive_stream。
    """
    return [row for _, rows in archive_stream.appended for row in rows]


def _row(value: object, ts_ms: int, quality: str = "good") -> dict[str, object]:
    """构造测试点位的期望归档行载荷。

    Args: value, ts_ms, quality。
    """
    return {
        "point_code": "outlet_temp",
        "value": value,
        "ts_ms": ts_ms,
        "quality": quality,
    }


@pytest.fixture
def build_heartbeat_buffer(
    archive_stream: Any,
    build_plan_view: Any,
    build_plan: Any,
    build_source: Any,
    build_point: Any,
) -> Any:
    """返回构造预热心跳归档缓冲实例的工厂函数。

    Args: archive_stream, build_plan_view, build_plan, build_source,
        build_point。
    """

    async def build(
        clock: FakeClock,
        liveness: FakeLiveness | None,
        **point_overrides: object,
    ) -> ArchiveBuffer:
        """创建并初始化绑定时钟与在线状态的归档缓冲。

        Args: clock, liveness, **point_overrides。
        """
        fields: dict[str, object] = {"archive_max_interval_ms": HEARTBEAT_MS}
        fields.update(point_overrides)
        plan = build_plan(
            sources=(
                build_source(points=(build_point("outlet_temp", **fields),)),
            )
        )
        buffer = ArchiveBuffer(
            stream=archive_stream,
            plan=build_plan_view(plan),
            options=OPTIONS,
            clock=clock,
        )
        if liveness is not None:
            buffer.bind_liveness(liveness)
        await buffer.flush_once()
        return buffer

    return build


async def test_a_subscribed_point_that_never_changes_still_gets_heartbeat_rows(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证值恒定的订阅点位在心跳到期后会补发归档行。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(clock, _subscribing(SOURCE_ID))
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream) == [
        _row(21.5, TS_MS),
        _row(21.5, TS_MS + HEARTBEAT_MS),
    ]


async def test_heartbeats_are_counted(build_heartbeat_buffer: Any) -> None:
    """验证心跳补发记录会被正确计数。

    Args: build_heartbeat_buffer。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(clock, _subscribing(SOURCE_ID))
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert buffer.heartbeats == 1


async def test_a_source_that_is_not_subscribing_gets_no_heartbeat(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证非订阅数据源不会生成心跳补发记录。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(clock, FakeLiveness())
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream) == [_row(21.5, TS_MS)]


async def test_without_a_liveness_face_nothing_is_ever_made_up(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证未绑定在线状态接口时不会补发任何心跳记录。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(clock, None)
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream) == [_row(21.5, TS_MS)]


async def test_a_point_without_a_heartbeat_is_left_alone(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证未配置心跳周期的点位不会触发补发。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(
        clock, _subscribing(SOURCE_ID), archive_max_interval_ms=0
    )
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS * 10)
    await buffer.flush_once()
    assert _payloads(archive_stream) == [_row(21.5, TS_MS)]


async def test_the_heartbeat_keeps_the_device_clock_of_the_last_reading(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证心跳补发时刻延续最近一次设备读数的时钟基准。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS + 800)
    buffer = await build_heartbeat_buffer(clock, _subscribing(SOURCE_ID))
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream)[-1] == _row(21.5, TS_MS + HEARTBEAT_MS)


async def test_a_stale_initial_value_anchors_the_grid_on_the_local_clock(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证过旧初值会以本地时钟重新锚定心跳时间网格。

    Args: build_heartbeat_buffer, archive_stream。
    """
    three_days_ms = 3 * 86_400_000
    clock = FakeClock(TS_MS + three_days_ms)
    buffer = await build_heartbeat_buffer(clock, _subscribing(SOURCE_ID))
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream)[-1] == _row(
        21.5, TS_MS + three_days_ms + HEARTBEAT_MS
    )


async def test_a_polling_source_is_neither_heartbeated_nor_forgotten(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证轮询源不触发订阅心跳但切回订阅后保留观测状态。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    liveness = FakeLiveness(polling=(SOURCE_ID,))
    buffer = await build_heartbeat_buffer(clock, liveness)
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream) == [_row(21.5, TS_MS)]
    liveness.come_back(SOURCE_ID)
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream)[-1] == _row(21.5, TS_MS + 2 * HEARTBEAT_MS)


async def test_a_held_device_timestamp_does_not_stop_polling_history(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证设备时间戳停滞时轮询归档仍按心跳节奏推进。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(
        clock, FakeLiveness(polling=(SOURCE_ID,))
    )
    sink = buffer.sink_for(SOURCE_ID)
    sink("outlet_temp", 10, TS_MS, "good")
    clock.advance(HEARTBEAT_MS - 100)
    sink("outlet_temp", 10, TS_MS, "good")
    clock.advance(100)
    sink("outlet_temp", 10, TS_MS, "good")
    clock.advance(HEARTBEAT_MS)
    sink("outlet_temp", 10, TS_MS, "good")
    sink("outlet_temp", 25, TS_MS + 1_000, "good")
    await buffer.flush_once()
    assert _payloads(archive_stream) == [
        _row(10, TS_MS),
        _row(10, TS_MS + HEARTBEAT_MS),
        _row(10, TS_MS + 2 * HEARTBEAT_MS),
        _row(25, TS_MS + 1_000),
    ]


async def test_a_failed_poll_does_not_use_the_observation_clock(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证轮询失败坏读数不会使用观测时钟重复补行。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(
        clock, FakeLiveness(polling=(SOURCE_ID,))
    )
    sink = buffer.sink_for(SOURCE_ID)
    sink("outlet_temp", None, TS_MS, "bad")
    clock.advance(HEARTBEAT_MS)
    sink("outlet_temp", None, TS_MS, "bad")
    await buffer.flush_once()
    assert _payloads(archive_stream) == [_row(None, TS_MS, "bad")]


def _archive_plan(version: str, *, is_enabled: bool) -> CollectPlan:
    """构造单点位归档开关可配的采集计划。

    Args: version, is_enabled。
    """
    return CollectPlan(
        version=version,
        sources=(
            PlanSource(
                source_id=SOURCE_ID,
                code="line-1",
                protocol="opcua",
                endpoint="opc.tcp://local:4840",
                points=(
                    PlanPoint(
                        point_code="outlet_temp",
                        address="ns=2;s=outlet_temp",
                        sampling_interval_ms=1_000,
                        archive_enabled=is_enabled,
                        archive_max_interval_ms=HEARTBEAT_MS,
                    ),
                ),
            ),
        ),
    )


@pytest.mark.parametrize("was_enabled", [False, True], ids=["enable", "resume"])
async def test_enabling_archiving_uses_the_latest_live_subscription_value(
    archive_stream: Any, build_plan_view: Any, was_enabled: bool
) -> None:
    """验证开启或恢复归档时采用最新有效订阅读数。

    Args: archive_stream, build_plan_view, was_enabled。
    """
    clock = FakeClock(TS_MS)
    plan = build_plan_view(_archive_plan("initial", is_enabled=was_enabled))
    buffer = ArchiveBuffer(
        stream=archive_stream, plan=plan, options=OPTIONS, clock=clock
    )
    buffer.bind_liveness(_subscribing(SOURCE_ID))
    sink = buffer.sink_for(SOURCE_ID)
    sink("outlet_temp", 10, TS_MS, "good")
    await buffer.flush_once()
    plan.replace(_archive_plan("off", is_enabled=False))
    clock.advance(HEARTBEAT_MS)
    sink("outlet_temp", 99, clock.now_ms, "good")
    await buffer.flush_once()
    plan.replace(_archive_plan("on", is_enabled=True))
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    initial = [_row(10, TS_MS)] if was_enabled else []
    assert _payloads(archive_stream) == [
        *initial,
        _row(99, TS_MS + 2 * HEARTBEAT_MS),
    ]


async def test_enabling_archiving_waits_for_the_next_valid_observation(
    archive_stream: Any, build_plan_view: Any
) -> None:
    """验证最新观测质量异常时开启归档会等待下一条有效读数。

    Args: archive_stream, build_plan_view。
    """
    clock = FakeClock(TS_MS)
    plan = build_plan_view(_archive_plan("initial", is_enabled=False))
    buffer = ArchiveBuffer(
        stream=archive_stream, plan=plan, options=OPTIONS, clock=clock
    )
    buffer.bind_liveness(_subscribing(SOURCE_ID))
    sink = buffer.sink_for(SOURCE_ID)
    sink("outlet_temp", 10, TS_MS, "good")
    clock.advance(HEARTBEAT_MS)
    sink("outlet_temp", None, clock.now_ms, "bad")
    await buffer.flush_once()
    plan.replace(_archive_plan("on", is_enabled=True))
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream) == []


async def test_resuming_a_held_poll_records_the_first_new_observation(
    archive_stream: Any, build_plan_view: Any
) -> None:
    """验证恢复轮询归档后首条新观测会被记录。

    Args: archive_stream, build_plan_view。
    """
    clock = FakeClock(TS_MS)
    plan = build_plan_view(_archive_plan("initial", is_enabled=True))
    buffer = ArchiveBuffer(
        stream=archive_stream, plan=plan, options=OPTIONS, clock=clock
    )
    buffer.bind_liveness(FakeLiveness(polling=(SOURCE_ID,)))
    sink = buffer.sink_for(SOURCE_ID)
    sink("outlet_temp", 10, TS_MS, "good")
    await buffer.flush_once()
    plan.replace(_archive_plan("off", is_enabled=False))
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    plan.replace(_archive_plan("on", is_enabled=True))
    clock.advance(HEARTBEAT_MS)
    sink("outlet_temp", 10, TS_MS, "good")
    await buffer.flush_once()
    assert _payloads(archive_stream) == [
        _row(10, TS_MS),
        _row(10, TS_MS + 2 * HEARTBEAT_MS),
    ]


async def test_disabling_globally_resets_the_baseline_without_a_new_reading(
    archive_stream: Any, build_plan_view: Any
) -> None:
    """验证全局关闭再恢复归档后会重置基线并补记当前读数。

    Args: archive_stream, build_plan_view。
    """
    clock = FakeClock(TS_MS + 800)
    active = _archive_plan("initial", is_enabled=True)
    plan = build_plan_view(active)
    buffer = ArchiveBuffer(
        stream=archive_stream, plan=plan, options=OPTIONS, clock=clock
    )
    buffer.bind_liveness(_subscribing(SOURCE_ID))
    buffer.sink_for(SOURCE_ID)("outlet_temp", 10, TS_MS, "good")
    await buffer.flush_once()
    plan.replace(
        active.model_copy(
            update={
                "version": "off",
                "params": {"archive": {"enabled": False}},
            }
        )
    )
    clock.advance(1_000)
    await buffer.flush_once()
    plan.replace(active.model_copy(update={"version": "on"}))
    clock.advance(1_000)
    await buffer.flush_once()
    assert _payloads(archive_stream) == [
        _row(10, TS_MS),
        _row(10, TS_MS + 2_800),
    ]


async def test_invalidating_a_point_discards_its_archive_observation(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证显式失效点位会清除其待补发观测与基线。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(clock, _subscribing(SOURCE_ID))
    sink = buffer.sink_for(SOURCE_ID)
    sink("outlet_temp", 10, TS_MS, "good")
    buffer.invalidate_point(SOURCE_ID, "outlet_temp")
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    sink("outlet_temp", 10, TS_MS + 1, "good")
    await buffer.flush_once()
    assert _payloads(archive_stream) == [
        _row(10, TS_MS),
        _row(10, TS_MS + 1),
    ]


async def test_the_heartbeat_carries_the_latest_reading_inside_the_deadband(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证心跳补发会携带死区内的最新读数。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(
        clock, _subscribing(SOURCE_ID), deadband=0.5
    )
    sink = buffer.sink_for(SOURCE_ID)
    sink("outlet_temp", 21.5, TS_MS, "good")
    sink("outlet_temp", 21.8, TS_MS + 100, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream) == [
        _row(21.5, TS_MS),
        _row(21.8, TS_MS + HEARTBEAT_MS),
    ]


async def test_heartbeats_land_on_a_grid_from_the_last_real_reading(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证存在扫描抖动时心跳时间戳仍对齐到固定周期网格。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(clock, _subscribing(SOURCE_ID))
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS + 700)
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS + 600)
    await buffer.flush_once()
    assert [row["ts_ms"] for row in _payloads(archive_stream)] == [
        TS_MS,
        TS_MS + HEARTBEAT_MS,
        TS_MS + 2 * HEARTBEAT_MS,
    ]


async def test_a_long_stall_yields_the_latest_slot_only(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证长时间停顿恢复后仅补发最新一个网格槽位。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(clock, _subscribing(SOURCE_ID))
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(3 * HEARTBEAT_MS + 500)
    await buffer.flush_once()
    assert [row["ts_ms"] for row in _payloads(archive_stream)] == [
        TS_MS,
        TS_MS + 3 * HEARTBEAT_MS,
    ]


async def test_the_same_slot_is_never_sent_twice(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证同一心跳网格槽位不会重复发送。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(clock, _subscribing(SOURCE_ID))
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS // 2)
    await buffer.flush_once()
    assert len(_payloads(archive_stream)) == 2


async def test_a_real_reading_restarts_the_heartbeat_grid(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证收到新真实读数后会以新时刻重新起算心跳网格。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(clock, _subscribing(SOURCE_ID))
    sink = buffer.sink_for(SOURCE_ID)
    sink("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    clock.advance(700)
    sink("outlet_temp", 25.0, TS_MS + 700, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream) == [
        _row(21.5, TS_MS),
        _row(25.0, TS_MS + 700),
        _row(25.0, TS_MS + 700 + HEARTBEAT_MS),
    ]


async def test_a_source_seen_offline_is_not_heartbeated_until_it_reads_again(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证数据源掉线重连后需收到新读数才恢复心跳补发。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    liveness = _subscribing(SOURCE_ID)
    buffer = await build_heartbeat_buffer(clock, liveness)
    sink = buffer.sink_for(SOURCE_ID)
    sink("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    liveness.go_offline(SOURCE_ID)
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    liveness.come_back(SOURCE_ID)
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream) == [_row(21.5, TS_MS)]
    sink("outlet_temp", 21.5, TS_MS + 2 * HEARTBEAT_MS, "good")
    await buffer.flush_once()
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert [row["ts_ms"] for row in _payloads(archive_stream)] == [
        TS_MS,
        TS_MS + 2 * HEARTBEAT_MS,
        TS_MS + 3 * HEARTBEAT_MS,
    ]


async def test_a_point_dropped_from_the_plan_stops_heartbeating(
    build_heartbeat_buffer: Any,
    archive_stream: Any,
    build_plan_view: Any,
    build_plan: Any,
    build_source: Any,
) -> None:
    """验证从采集计划移除的点位不再触发心跳补发。

    Args: build_heartbeat_buffer, archive_stream, build_plan_view, build_plan,
        build_source。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(clock, _subscribing(SOURCE_ID))
    buffer.sink_for(SOURCE_ID)("outlet_temp", 21.5, TS_MS, "good")
    await buffer.flush_once()
    plan_view = buffer._plan  # pyright: ignore[reportPrivateUsage]
    assert isinstance(plan_view, build_plan_view)
    plan_view.replace(
        build_plan(version="v2", sources=(build_source(points=()),))
    )
    clock.advance(HEARTBEAT_MS)
    await buffer.flush_once()
    assert _payloads(archive_stream) == [_row(21.5, TS_MS)]


async def test_poll_archive_uses_observation_when_device_clock_is_ahead(
    build_heartbeat_buffer: Any, archive_stream: Any
) -> None:
    """验证设备时钟超前时轮询归档使用观测时钟生成周期行。

    Args: build_heartbeat_buffer, archive_stream。
    """
    clock = FakeClock(TS_MS)
    buffer = await build_heartbeat_buffer(
        clock, FakeLiveness(polling=(SOURCE_ID,))
    )
    sink = buffer.sink_for(SOURCE_ID)
    device_ms = TS_MS + 10 * HEARTBEAT_MS
    sink("outlet_temp", 10, device_ms, "good")
    for _ in range(3):
        clock.advance(HEARTBEAT_MS)
        sink("outlet_temp", 10, device_ms, "good")
    await buffer.flush_once()
    assert _payloads(archive_stream) == [
        _row(10, device_ms),
        *[_row(10, TS_MS + interval * HEARTBEAT_MS) for interval in (1, 2, 3)],
    ]

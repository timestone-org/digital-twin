"""发布循环单活、多链路隔离与运行参数热更新契约测试。"""

import asyncio
from dataclasses import dataclass, field

from platform_server.publish_knobs import PublishKnobs, knobs_of
from platform_server.publisher import Lane, LoopOptions, PublisherRuntime
from unit.publish_fakes import FakeLease

WINDOW_S = 0.01  # 默认发布窗口秒数
RECONCILE_INTERVAL_S = 30.0  # 默认对账间隔秒数


@dataclass
class SpyLane:
    """记录发布节拍与缓存清理次数的链路测试替身。"""

    name: str = "dashboard"
    ticks: int = 0
    forgotten: int = 0
    failure: Exception | None = None
    stall_s: float = 0.0
    target_ticks: int = 1
    rounds: list[tuple[int, int]] = field(default_factory=list[tuple[int, int]])
    sizes: list[int] = field(default_factory=list[int])
    reached: asyncio.Event = field(default_factory=asyncio.Event)

    async def publish(self) -> None:
        """执行一拍发布并按配置触发完成事件或抛出异常。"""
        self.ticks += 1
        if self.stall_s:
            await asyncio.sleep(self.stall_s)
        if self.ticks >= self.target_ticks:
            self.reached.set()
        if self.failure is not None:
            raise self.failure

    async def reconcile(self) -> tuple[int, int]:
        """记录一次对账调用并返回零变更计数。"""
        result = (0, 0)
        self.rounds.append(result)
        return result

    def forget_all(self) -> None:
        """递增缓存清理计数。"""
        self.forgotten += 1

    def resize(self, max_items: int) -> None:
        """记录新的单帧上限。

        Args: max_items。
        """
        self.sizes.append(max_items)

    def as_lane(self) -> Lane:
        """将当前替身适配为发布链路对象。"""
        return Lane(
            name=self.name,
            reconcile=self.reconcile,
            tick=self.publish,
            forget_all=self.forget_all,
            resize=self.resize,
        )


@dataclass
class FakeKnobs:
    """按序回一份旋钮；给了 `failure` 就抛。"""

    knobs: PublishKnobs
    failure: Exception | None = None
    reads: int = 0

    async def read(self) -> PublishKnobs:
        """记录读取次数并返回预设旋钮或抛出异常。"""
        self.reads += 1
        if self.failure is not None:
            raise self.failure
        return self.knobs


@dataclass
class Harness:
    """一套装好的循环与它的假件。"""

    runtime: PublisherRuntime
    lease: FakeLease
    publisher: SpyLane
    reconciler: SpyLane
    collect: SpyLane


def build_harness(
    *,
    is_grantable: bool = True,
    is_renewable: bool = True,
    reconcile_interval_s: float = RECONCILE_INTERVAL_S,
    knobs: FakeKnobs | None = None,
    lease_ttl_s: float | None = None,
) -> Harness:
    """装一套循环，两条链路各一件假件。

    Args: is_grantable, is_renewable, reconcile_interval_s, knobs, lease_ttl_s。
    """
    lease = FakeLease(is_grantable=is_grantable, is_renewable=is_renewable)
    dashboards = SpyLane(name="dashboard")
    collect = SpyLane(name="collect")
    runtime = PublisherRuntime(
        lease=lease,
        lanes=(dashboards.as_lane(), collect.as_lane()),
        options=LoopOptions(
            window_s=WINDOW_S,
            reconcile_interval_s=reconcile_interval_s,
            lease_ttl_s=lease_ttl_s,
        ),
        read_knobs=None if knobs is None else knobs.read,
    )
    return Harness(
        runtime=runtime,
        lease=lease,
        publisher=dashboards,
        reconciler=dashboards,
        collect=collect,
    )


async def test_a_replica_without_the_lease_publishes_nothing() -> None:
    """验证未获得租约的副本不会执行发布。"""
    harness = build_harness(is_grantable=False)
    await harness.runtime.tick()
    assert harness.publisher.ticks == 0
    assert harness.runtime.is_leader is False


async def test_the_replica_that_takes_the_lease_publishes() -> None:
    """验证获得租约的副本执行发布并标记为主副本。"""
    harness = build_harness()
    await harness.runtime.tick()
    assert harness.publisher.ticks == 1
    assert harness.runtime.is_leader is True


async def test_a_held_lease_is_renewed_on_the_next_tick() -> None:
    """验证已持有的租约在下一拍会被续期。"""
    harness = build_harness()
    await harness.runtime.tick()
    await harness.runtime.tick()
    assert harness.lease.ledger == ["acquire", "renew"]


async def test_losing_the_renewal_stops_publishing_at_once() -> None:
    """验证续租失败后立即停止发布并退出主状态。"""
    harness = build_harness(is_renewable=False)
    await harness.runtime.tick()
    await harness.runtime.tick()
    assert harness.publisher.ticks == 1
    assert harness.runtime.is_leader is False


async def test_losing_the_lease_drops_the_process_cache() -> None:
    """验证续租失败后清理进程内发布缓存。"""
    harness = build_harness(is_renewable=False)
    await harness.runtime.tick()
    await harness.runtime.tick()
    assert harness.publisher.forgotten == 1


async def test_the_topics_are_reconciled_on_the_first_tick() -> None:
    """验证首拍会执行主题对账。"""
    harness = build_harness()
    await harness.runtime.tick()
    assert harness.reconciler.rounds == [(0, 0)]


async def test_the_reconcile_does_not_run_every_tick() -> None:
    """验证未到对账间隔时不会每拍重复对账。"""
    harness = build_harness()
    await harness.runtime.tick()
    await harness.runtime.tick()
    assert len(harness.reconciler.rounds) == 1


async def test_a_short_interval_lets_the_reconcile_run_again() -> None:
    """验证对账间隔到期后会在后续节拍再次对账。"""
    harness = build_harness(reconcile_interval_s=0.0)
    await harness.runtime.tick()
    await harness.runtime.tick()
    assert len(harness.reconciler.rounds) == 2


async def test_a_failed_tick_does_not_kill_the_loop() -> None:
    """验证单拍发布异常不会终止持续运行循环。"""
    harness = build_harness()
    harness.publisher.failure = RuntimeError("这一拍炸了")
    harness.publisher.target_ticks = 2
    task = asyncio.create_task(harness.runtime.run())
    await asyncio.wait_for(harness.publisher.reached.wait(), timeout=2.0)
    harness.runtime.stop()
    await task
    assert harness.publisher.ticks >= 2


async def test_both_lanes_publish_on_the_same_tick() -> None:
    """验证两条发布链路在同一节拍内都会执行。"""
    harness = build_harness()
    await harness.runtime.tick()
    assert (harness.publisher.ticks, harness.collect.ticks) == (1, 1)


async def test_a_broken_lane_does_not_stop_the_other_one() -> None:
    """验证单条链路失败不影响其他链路继续发布。"""
    harness = build_harness()
    harness.publisher.failure = RuntimeError("大屏这条炸了")
    await harness.runtime.tick()
    assert harness.collect.ticks == 1


async def test_losing_the_lease_drops_every_lane_cache() -> None:
    """验证失去租约后会清理所有链路的缓存。"""
    harness = build_harness(is_renewable=False)
    await harness.runtime.tick()
    await harness.runtime.tick()
    assert (harness.publisher.forgotten, harness.collect.forgotten) == (1, 1)


async def test_stopping_the_loop_lets_it_finish_the_tick_in_hand() -> None:
    """验证停止与 drain 会等待当前节拍安全结束。"""
    harness = build_harness()
    task = asyncio.create_task(harness.runtime.run())
    await asyncio.wait_for(harness.publisher.reached.wait(), timeout=2.0)
    harness.runtime.stop()
    await harness.runtime.drain(timeout_s=1.0)
    await task
    assert harness.publisher.ticks >= 1


async def test_a_replica_that_never_led_gives_up_no_lease() -> None:
    """验证从未持主态的副本释放时不调用底层释放。"""
    harness = build_harness(is_grantable=False)
    await harness.runtime.tick()
    await harness.runtime.release()
    assert "release" not in harness.lease.ledger


async def test_standing_down_hands_the_lease_back_immediately() -> None:
    """验证主副本主动退位时立即归还租约。"""
    harness = build_harness()
    await harness.runtime.tick()
    await harness.runtime.release()
    assert harness.lease.ledger == ["acquire", "release"]
    assert harness.runtime.is_leader is False


async def test_draining_returns_when_the_loop_is_already_idle() -> None:
    """验证循环空闲时 drain 能够直接返回。"""
    harness = build_harness()
    await harness.runtime.drain(timeout_s=0.05)
    assert harness.publisher.ticks == 0


# 调整后的运行参数样本
TUNED = PublishKnobs(window_s=0.5, reconcile_interval_s=7.0, max_items=10)


async def test_saved_runtime_params_reach_the_loop_and_every_lane() -> None:
    """验证新读取的运行参数生效于循环与每条链路。"""
    knobs = FakeKnobs(knobs=TUNED)
    harness = build_harness(knobs=knobs)
    await harness.runtime.tick()
    options = harness.runtime._options
    assert (options.window_s, options.reconcile_interval_s) == (0.5, 7.0)
    assert harness.publisher.sizes == [10]
    assert harness.collect.sizes == [10]


async def test_runtime_params_are_reread_only_when_reconciling() -> None:
    """验证运行参数仅在对账节拍重新读取。"""
    knobs = FakeKnobs(knobs=TUNED)
    harness = build_harness(knobs=knobs)
    await harness.runtime.tick()
    await harness.runtime.tick()
    assert knobs.reads == 1


async def test_a_failed_param_read_keeps_the_pace_and_still_publishes() -> None:
    """验证运行参数读取失败时沿用旧节拍并照常发布。"""
    knobs = FakeKnobs(knobs=TUNED, failure=RuntimeError("库抖了"))
    harness = build_harness(knobs=knobs)
    await harness.runtime.tick()
    options = harness.runtime._options
    assert options.window_s == WINDOW_S
    assert harness.publisher.ticks == 1
    assert harness.publisher.sizes == []


def test_knobs_fall_back_to_settings_for_missing_values() -> None:
    """验证缺失参数项时回退到启动配置默认值。"""
    knobs = knobs_of(
        {}, window_ms=2000, reconcile_s=5.0, max_items=200, lease_ttl_s=15
    )
    assert knobs == PublishKnobs(
        window_s=2.0, reconcile_interval_s=5.0, max_items=200
    )


def test_knobs_take_the_saved_values() -> None:
    """验证有效覆盖值会替换启动配置默认值。"""
    knobs = knobs_of(
        {
            "publish_window_ms": 500,
            "publish_max_items": 10,
            "publish_reconcile_interval_s": 7.0,
        },
        window_ms=2000,
        reconcile_s=5.0,
        max_items=200,
        lease_ttl_s=15,
    )
    assert knobs == TUNED


def test_a_window_longer_than_half_the_lease_is_capped() -> None:
    """验证发布窗口超过租约半值时会被上限截断。"""
    knobs = knobs_of(
        {"publish_window_ms": 60_000},
        window_ms=2000,
        reconcile_s=5.0,
        max_items=200,
        lease_ttl_s=15,
    )
    assert knobs.window_s == 7.5


def test_a_mistyped_value_falls_back_instead_of_zero() -> None:
    """验证类型或下界非法的值会安全回退而非归零。"""
    knobs = knobs_of(
        {"publish_max_items": True, "publish_window_ms": 0},
        window_ms=2000,
        reconcile_s=5.0,
        max_items=200,
        lease_ttl_s=15,
    )
    assert knobs.max_items == 200
    assert knobs.window_s == 0.1


async def test_a_stalled_lane_cannot_outlive_the_lease() -> None:
    """验证阻塞链路受租约预算约束且不影响另一链路。"""
    harness = build_harness(lease_ttl_s=0.2)
    harness.publisher.stall_s = 5.0
    await asyncio.wait_for(harness.runtime.tick(), timeout=1.0)
    assert harness.collect.ticks == 1
    assert not harness.publisher.reached.is_set()


async def test_an_overrun_tick_drops_every_lane_cache() -> None:
    """验证节拍超时截断后清理所有链路缓存。"""
    harness = build_harness(lease_ttl_s=0.2)
    harness.publisher.stall_s = 5.0
    await harness.runtime.tick()
    assert (harness.publisher.forgotten, harness.collect.forgotten) == (1, 1)


@dataclass
class StalledKnobs:
    """模拟读取运行参数超时阻塞的替身。"""

    stall_s: float

    async def read(self) -> PublishKnobs:
        """持续阻塞后返回预设旋钮。"""
        await asyncio.sleep(self.stall_s)
        return TUNED


async def test_a_stalled_param_read_cannot_outlive_the_lease() -> None:
    """验证读取运行参数超时不会拖垮租约并保持原节拍。"""
    harness = build_harness(lease_ttl_s=0.2)
    harness.runtime._read_knobs = StalledKnobs(stall_s=5.0).read
    await asyncio.wait_for(harness.runtime.tick(), timeout=1.0)
    assert harness.runtime._options.window_s == WINDOW_S


async def test_collect_publishes_while_dashboard_lane_is_waiting() -> None:
    """验证大屏链路等待期间采集链路仍可独立完成发布。"""
    harness = build_harness()
    entered = asyncio.Event()
    finished = asyncio.Event()

    async def slow_dashboard() -> None:
        """保持阻塞直至被取消的慢速大屏链路。"""
        entered.set()
        try:
            await asyncio.Event().wait()
        finally:
            finished.set()

    runtime = PublisherRuntime(
        lease=harness.lease,
        lanes=(
            Lane(
                "dashboard",
                harness.publisher.reconcile,
                slow_dashboard,
                harness.publisher.forget_all,
            ),
            harness.collect.as_lane(),
        ),
        options=LoopOptions(window_s=0.01, reconcile_interval_s=30),
    )
    tick = asyncio.create_task(runtime.tick())
    try:
        await asyncio.wait_for(entered.wait(), timeout=1)
        await asyncio.wait_for(harness.collect.reached.wait(), timeout=1)
    finally:
        tick.cancel()
        await asyncio.gather(tick, return_exceptions=True)
    assert finished.is_set()

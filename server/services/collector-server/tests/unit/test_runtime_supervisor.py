"""验证采集监督器的单活租约控制、计划收敛、失主撤回与关停排空契约。"""

import asyncio
from collections.abc import Iterable
from typing import Any
from uuid import uuid4

import pytest

from collector_server.apps.collect.errors import PlanUnavailable
from collector_server.apps.collect.plan.store import PlanStore
from collector_server.apps.collect.runtime import (
    supervisor as supervisor_module,
)
from collector_server.apps.collect.runtime.supervisor import (
    LEASE_KEY,
    LEASE_RENEW_INTERVAL_S,
    LEASE_TTL_S,
    CollectSupervisor,
    SupervisorOptions,
)


class FakeLease:
    """按预设序列返回结果的租约替身。"""

    def __init__(self, *, answers: list[bool] | None = None) -> None:
        """初始化租约替身状态。Args: answers。"""
        self.answers = answers or []
        self.acquired = 0
        self.renewed = 0
        self.released = 0

    def _next(self, *, is_granted_by_default: bool) -> bool:
        """弹出下一次租约结果或返回默认值。Args: is_granted_by_default。"""
        return self.answers.pop(0) if self.answers else is_granted_by_default

    async def acquire(self) -> bool:
        """记录并模拟抢占租约。"""
        self.acquired += 1
        return self._next(is_granted_by_default=True)

    async def renew(self) -> bool:
        """记录并模拟续期租约。"""
        self.renewed += 1
        return self._next(is_granted_by_default=True)

    async def release(self) -> None:
        """记录释放租约调用。"""
        self.released += 1

    async def ping(self) -> bool:
        """返回租约存储连通性状态。"""
        return True

    async def close(self) -> None:
        """关闭租约替身。"""
        return None  # noqa: RET501


class FakeFetcher:
    """按预设列表依次返回计划或异常的拉取器替身。"""

    def __init__(self, plans: list[Any]) -> None:
        """初始化计划序列。Args: plans。"""
        self.plans = plans
        self.calls = 0

    async def fetch(self) -> Any:
        """按调用序号返回对应计划或抛出预设异常。"""
        self.calls += 1
        plan = self.plans[min(self.calls - 1, len(self.plans) - 1)]
        if isinstance(plan, Exception):
            raise plan
        return plan


class FakeSession:
    """记录起停、撤销与点位更新调用的会话替身。"""

    def __init__(self, source: Any) -> None:
        """初始化会话替身状态。Args: source。"""
        self.source = source
        self.source_id = source.source_id
        self.applied: list[Any] = []
        self.invalidated: list[str] = []
        self.is_online = True
        self.is_subscribing = True
        self.is_stopped = False
        self.reported_stopped = 0
        self.driver = object()
        self._forever = asyncio.Event()

    async def run(self) -> None:
        """保持会话运行直至收到停止信号。"""
        await self._forever.wait()

    async def stop(self) -> None:
        """标记会话已停止并唤醒运行任务。"""
        self.is_stopped = True
        self._forever.set()

    def revoke(self) -> None:
        """立即撤销会话的在线与运行状态。"""
        self.is_online = False
        self.is_stopped = True

    def invalidate_points(self, point_codes: Iterable[str]) -> None:
        """记录被失效的点位编码列表。Args: point_codes。"""
        assert not self.is_stopped
        self.invalidated.extend(point_codes)

    async def report_stopped(self) -> None:
        """累计会话离线状态上报次数。"""
        self.reported_stopped += 1

    async def apply(self, source: Any) -> None:
        """记录增量应用的数据源配置。Args: source。"""
        self.applied.append(source)


class UnavailablePlan:
    """始终抛出计划不可用异常的拉取器替身。"""

    async def fetch(self) -> Any:
        """抛出计划不可用异常。"""
        raise PlanUnavailable("拉不到采集计划")


class ExplodingPlan:
    """始终抛出非预期运行期异常的拉取器替身。"""

    async def fetch(self) -> Any:
        """抛出运行期异常。"""
        raise RuntimeError("谁也没想到")


async def _until(is_done: Any, *, timeout_s: float = 3.0) -> None:
    """等待条件成立并在超时后失败。Args: is_done, timeout_s。"""
    async with asyncio.timeout(timeout_s):
        while not is_done():  # noqa: ASYNC110
            await asyncio.sleep(0)


def _supervisor(
    lease: FakeLease,
    fetcher: FakeFetcher,
    *,
    renew_interval_s: float = LEASE_RENEW_INTERVAL_S,
) -> tuple[CollectSupervisor, list[FakeSession]]:
    """构造测试用监督器与会话记录列表。

    Args: lease, fetcher, renew_interval_s。
    """
    built: list[FakeSession] = []

    def builder(source: Any) -> FakeSession:
        """创建并记录测试会话替身。Args: source。"""
        session = FakeSession(source)
        built.append(session)
        return session

    supervisor = CollectSupervisor(
        lease=lease,
        plan=PlanStore(fetcher=fetcher),
        builder=builder,
        options=SupervisorOptions(
            plan_refresh_interval_s=0.0, lease_renew_interval_s=renew_interval_s
        ),
        clock=lambda: 0,
    )
    return supervisor, built


def test_lease_key_and_ttl_match_the_design() -> None:
    """验证租约键名与过期时间常量符合约定。"""
    assert (LEASE_KEY, LEASE_TTL_S) == ("collect:leader", 15)


def test_renew_interval_is_well_inside_the_lease() -> None:
    """验证续期间隔显著小于租约过期时间。"""
    assert LEASE_RENEW_INTERVAL_S * 2 < LEASE_TTL_S


async def test_a_replica_that_cannot_take_the_lease_builds_nothing(
    build_plan: Any,
) -> None:
    """验证未获取租约的副本不会创建任何会话。Args: build_plan。"""
    lease = FakeLease(answers=[False])
    supervisor, built = _supervisor(lease, FakeFetcher([build_plan()]))
    await supervisor.tick()
    assert built == []
    assert supervisor.is_leader is False


async def test_taking_the_lease_converges_the_whole_plan(
    build_plan: Any,
) -> None:
    """验证获取租约后会为计划中的全部数据源创建会话。Args: build_plan。"""
    supervisor, built = _supervisor(FakeLease(), FakeFetcher([build_plan()]))
    await supervisor.tick()
    assert [session.source_id for session in built] == [
        source.source_id for source in build_plan().sources
    ]
    await supervisor.stop()


async def test_one_invalid_source_does_not_block_other_sessions(
    build_plan: Any, build_source: Any
) -> None:
    """验证单个非法数据源不会阻断其他健康数据源建会。

    Args: build_plan, build_source。
    """
    invalid = build_source(uuid4())
    healthy = build_source(uuid4())
    built: list[FakeSession] = []

    def builder(source: Any) -> FakeSession:
        """为健康数据源创建会话并对非法数据源抛错。Args: source。"""
        if source.source_id == invalid.source_id:
            raise ValueError("invalid source")
        session = FakeSession(source)
        built.append(session)
        return session

    supervisor = CollectSupervisor(
        lease=FakeLease(),
        plan=PlanStore(
            fetcher=FakeFetcher([build_plan(sources=(invalid, healthy))])
        ),
        builder=builder,
        options=SupervisorOptions(plan_refresh_interval_s=0.0),
        clock=lambda: 0,
    )
    await supervisor.tick()
    assert [session.source_id for session in built] == [healthy.source_id]
    await supervisor.stop()


async def test_losing_the_lease_stops_every_session(build_plan: Any) -> None:
    """验证失去租约后会停止所有会话并放弃主节点身份。Args: build_plan。"""
    lease = FakeLease(answers=[True, False])
    supervisor, built = _supervisor(lease, FakeFetcher([build_plan()]))
    await supervisor.tick()
    await supervisor.tick()
    assert built[0].is_stopped is True
    assert supervisor.is_leader is False


async def test_lease_loss_revokes_all_sources_before_slow_teardown(
    build_plan: Any, build_source: Any
) -> None:
    """验证失主后会在慢会话拆除前立即撤销其余会话。

    Args: build_plan, build_source。
    """
    first = build_source(uuid4())
    second = build_source(uuid4())
    lease = FakeLease(answers=[True, False])
    plan = build_plan(sources=(first, second))
    supervisor, built = _supervisor(lease, FakeFetcher([plan]))
    await supervisor.tick()
    entered = asyncio.Event()
    release = asyncio.Event()

    async def slow_stop() -> None:
        """阻塞等待释放以模拟缓慢关停。"""
        entered.set()
        await release.wait()

    built[0].stop = slow_stop
    dropping = asyncio.create_task(supervisor.tick())
    await asyncio.wait_for(entered.wait(), timeout=1)
    assert built[1].is_stopped is True
    assert built[1].is_online is False
    release.set()
    await asyncio.wait_for(dropping, timeout=1)


async def test_subscribing_is_answered_by_the_live_session(
    build_plan: Any,
) -> None:
    """验证订阅状态查询反映当前存活会话的状态。Args: build_plan。"""
    supervisor, built = _supervisor(FakeLease(), FakeFetcher([build_plan()]))
    source_id = build_plan().sources[0].source_id
    assert supervisor.is_subscribing(source_id) is False
    await supervisor.tick()
    assert supervisor.is_subscribing(source_id) is True
    built[0].is_subscribing = False
    assert supervisor.is_subscribing(source_id) is False
    assert supervisor.is_subscribing(uuid4()) is False
    await supervisor.stop()


async def test_a_dropped_session_is_no_longer_subscribing(
    build_plan: Any,
) -> None:
    """验证失主拆除会话后订阅与在线状态均为否。Args: build_plan。"""
    lease = FakeLease(answers=[True, False])
    supervisor, _ = _supervisor(lease, FakeFetcher([build_plan()]))
    source_id = build_plan().sources[0].source_id
    await supervisor.tick()
    await supervisor.tick()
    assert supervisor.is_subscribing(source_id) is False
    assert supervisor.is_online(source_id) is False


async def test_online_is_answered_by_the_live_session(build_plan: Any) -> None:
    """验证在线状态查询反映当前存活会话的状态。Args: build_plan。"""
    supervisor, built = _supervisor(FakeLease(), FakeFetcher([build_plan()]))
    source_id = build_plan().sources[0].source_id
    await supervisor.tick()
    assert supervisor.is_online(source_id) is True
    built[0].is_online = False
    assert supervisor.is_online(source_id) is False
    await supervisor.stop()


async def test_an_unchanged_plan_version_leaves_sessions_alone(
    build_plan: Any,
) -> None:
    """验证计划版本未变化时不会重建或重复应用会话。Args: build_plan。"""
    supervisor, built = _supervisor(
        FakeLease(), FakeFetcher([build_plan(), build_plan()])
    )
    await supervisor.tick()
    await supervisor.tick()
    assert len(built) == 1
    assert built[0].applied == []
    await supervisor.stop()


async def test_a_removed_source_loses_its_session(
    build_plan: Any, build_source: Any
) -> None:
    """验证计划移除的数据源会停止旧会话并建立新数据源会话。

    Args: build_plan, build_source。
    """
    supervisor, built = _supervisor(
        FakeLease(),
        FakeFetcher(
            [
                build_plan(),
                build_plan(version="v2", sources=(build_source(uuid4()),)),
            ]
        ),
    )
    await supervisor.tick()
    await supervisor.tick()
    assert built[0].is_stopped is True
    assert len(built) == 2
    await supervisor.stop()


async def test_changing_only_the_points_keeps_the_connection(
    build_plan: Any, build_source: Any, build_point: Any
) -> None:
    """验证仅变更点位时复用原会话并增量应用。

    Args: build_plan, build_source, build_point。
    """
    grown = build_source(points=(build_point("a"), build_point("b")))
    supervisor, built = _supervisor(
        FakeLease(),
        FakeFetcher([build_plan(), build_plan(version="v2", sources=(grown,))]),
    )
    await supervisor.tick()
    await supervisor.tick()
    assert len(built) == 1
    assert built[0].applied == [grown]
    await supervisor.stop()


async def test_changing_the_endpoint_rebuilds_the_session(
    build_plan: Any, build_source: Any
) -> None:
    """验证端点变更会失效旧点位并重建会话。Args: build_plan, build_source。"""
    moved = build_source(endpoint="opc.tcp://10.0.0.9:4840/line-1")
    supervisor, built = _supervisor(
        FakeLease(),
        FakeFetcher([build_plan(), build_plan(version="v2", sources=(moved,))]),
    )
    await supervisor.tick()
    await supervisor.tick()
    assert built[0].is_stopped is True
    assert built[0].invalidated == ["outlet_temp"]
    assert len(built) == 2
    await supervisor.stop()


async def test_without_a_plan_nothing_is_built(build_plan: Any) -> None:
    """验证无法获取计划时不会创建会话。Args: build_plan。"""
    supervisor, built = _supervisor(FakeLease(), FakeFetcher([build_plan()]))
    supervisor._plan = PlanStore(fetcher=UnavailablePlan())
    await supervisor.tick()
    assert built == []


async def test_one_bad_tick_does_not_take_the_main_loop_down(
    build_plan: Any,
) -> None:
    """验证单次拉取异常不会终止监督器主循环。Args: build_plan。"""
    lease = FakeLease()
    supervisor, built = _supervisor(lease, FakeFetcher([build_plan()]))
    supervisor._plan = PlanStore(fetcher=ExplodingPlan())
    await supervisor.start()
    await _until(lambda: lease.acquired >= 1)
    await supervisor.stop()
    assert built == []
    assert lease.acquired >= 1


async def test_shutdown_lets_the_lease_go_after_the_sessions(
    build_plan: Any,
) -> None:
    """验证关停流程先停止会话再释放租约。Args: build_plan。"""
    lease = FakeLease()
    supervisor, built = _supervisor(lease, FakeFetcher([build_plan()]))
    await supervisor.start()
    await _until(lambda: bool(built))
    await supervisor.stop()
    assert built[0].is_stopped is True
    assert lease.released == 1


async def test_a_replica_that_never_led_does_not_release_a_lease() -> None:
    """验证从未取得租约的副本关停时不会释放租约。"""
    lease = FakeLease(answers=[False])
    supervisor, _ = _supervisor(lease, FakeFetcher([]))
    await supervisor.tick()
    await supervisor.stop()
    assert lease.released == 0


def _hang_stop(session: FakeSession, release: asyncio.Event) -> asyncio.Event:
    """令指定会话的停止动作阻塞直至释放事件置位。Args: session, release。"""
    entered = asyncio.Event()

    async def slow_stop() -> None:
        """阻塞等待释放事件后标记会话停止。"""
        entered.set()
        await release.wait()
        session.is_stopped = True
        session._forever.set()

    session.stop = slow_stop
    return entered


async def test_a_slow_converge_keeps_renewing_the_lease(
    build_plan: Any, build_source: Any
) -> None:
    """验证慢会话收敛期间仍持续续期租约。Args: build_plan, build_source。"""
    lease = FakeLease()
    plans = [
        build_plan(),
        build_plan(version="v2", sources=(build_source(uuid4()),)),
    ]
    supervisor, built = _supervisor(
        lease, FakeFetcher(plans), renew_interval_s=0.01
    )
    await supervisor.tick()
    release = asyncio.Event()
    entered = _hang_stop(built[0], release)
    ticking = asyncio.create_task(supervisor.tick())
    await asyncio.wait_for(entered.wait(), timeout=1)
    renewed_before = lease.renewed
    await _until(lambda: lease.renewed >= renewed_before + 3)
    release.set()
    await asyncio.wait_for(ticking, timeout=1)
    assert supervisor.is_leader is True
    assert len(built) == 2
    await supervisor.stop()


async def test_losing_the_lease_mid_converge_stops_and_builds_nothing_more(
    build_plan: Any, build_source: Any
) -> None:
    """验证收敛途中失主会终止后续建会且不上报离线。

    Args: build_plan, build_source。
    """
    lease = FakeLease()
    first = build_source(uuid4())
    second = build_source(uuid4())
    plans = [
        build_plan(sources=(first,)),
        build_plan(version="v2", sources=(second,)),
    ]
    supervisor, built = _supervisor(
        lease, FakeFetcher(plans), renew_interval_s=0.01
    )
    await supervisor.tick()
    release = asyncio.Event()
    entered = _hang_stop(built[0], release)
    ticking = asyncio.create_task(supervisor.tick())
    await asyncio.wait_for(entered.wait(), timeout=1)
    lease.answers = [False]
    await _until(lambda: supervisor.is_leader is False)
    release.set()
    await asyncio.wait_for(ticking, timeout=1)
    assert len(built) == 1
    assert supervisor.is_online(second.source_id) is False
    assert built[0].reported_stopped == 0


async def test_a_removed_source_is_reported_offline(
    build_plan: Any, build_source: Any
) -> None:
    """验证计划移除的数据源停止后会上报离线。Args: build_plan, build_source。"""
    supervisor, built = _supervisor(
        FakeLease(),
        FakeFetcher(
            [
                build_plan(),
                build_plan(version="v2", sources=(build_source(uuid4()),)),
            ]
        ),
    )
    await supervisor.tick()
    await supervisor.tick()
    assert built[0].reported_stopped == 1
    await supervisor.stop()


async def test_shutdown_reports_every_session_offline(build_plan: Any) -> None:
    """验证主动关停时会上报全部会话离线。Args: build_plan。"""
    supervisor, built = _supervisor(FakeLease(), FakeFetcher([build_plan()]))
    await supervisor.tick()
    await supervisor.stop()
    assert built[0].reported_stopped == 1


async def test_losing_the_lease_leaves_the_state_row_to_the_new_leader(
    build_plan: Any,
) -> None:
    """验证失主停止会话时不上报离线状态。Args: build_plan。"""
    lease = FakeLease(answers=[True, False])
    supervisor, built = _supervisor(lease, FakeFetcher([build_plan()]))
    await supervisor.tick()
    await supervisor.tick()
    assert built[0].is_stopped is True
    assert built[0].reported_stopped == 0


async def test_a_session_that_will_not_stop_is_cancelled_after_the_grace(
    build_plan: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证无法停止的会话在宽限期后被取消且正常释放租约。

    Args: build_plan, monkeypatch。
    """
    monkeypatch.setattr(supervisor_module, "DROP_GRACE_S", 0.05)
    lease = FakeLease()
    supervisor, built = _supervisor(lease, FakeFetcher([build_plan()]))
    await supervisor.tick()
    _hang_stop(built[0], asyncio.Event())
    async with asyncio.timeout(1):
        await supervisor.stop()
    assert lease.released == 1


async def test_the_plan_can_shorten_its_own_refresh_interval(
    build_plan: Any,
) -> None:
    """验证计划参数可缩短计划刷新周期。Args: build_plan。"""
    now = {"ms": 1_000_000}
    plan = build_plan(params={"collect": {"plan_refresh_interval_s": 5}})
    supervisor = CollectSupervisor(
        lease=FakeLease(),
        plan=PlanStore(fetcher=FakeFetcher([plan])),
        builder=FakeSession,
        options=SupervisorOptions(plan_refresh_interval_s=30.0),
        clock=lambda: now["ms"],
    )
    await supervisor.tick()
    now["ms"] += 6_000
    assert supervisor._is_plan_due() is True
    await supervisor.stop()


async def test_losing_the_lease_mid_converge_revokes_the_live_sessions(
    build_plan: Any, build_source: Any
) -> None:
    """验证收敛途中失主会立即撤销其余存活会话。

    Args: build_plan, build_source。
    """
    lease = FakeLease()
    first, second, third = (build_source(uuid4()) for _ in range(3))
    plans = [
        build_plan(sources=(first, second, third)),
        build_plan(version="v2", sources=(third,)),
    ]
    supervisor, built = _supervisor(
        lease, FakeFetcher(plans), renew_interval_s=0.01
    )
    await supervisor.tick()
    release = asyncio.Event()
    entered = _hang_stop(built[0], release)
    ticking = asyncio.create_task(supervisor.tick())
    await asyncio.wait_for(entered.wait(), timeout=1)
    lease.answers = [False]
    await _until(lambda: built[2].is_online is False)
    release.set()
    await asyncio.wait_for(ticking, timeout=1)
    assert built[1].reported_stopped == 0
    assert supervisor.is_online(third.source_id) is False


async def test_a_failed_offline_report_does_not_stop_the_teardown(
    build_plan: Any,
) -> None:
    """验证离线状态上报失败不会阻断会话停止流程。Args: build_plan。"""
    supervisor, built = _supervisor(FakeLease(), FakeFetcher([build_plan()]))
    await supervisor.tick()

    async def refuse() -> None:
        """模拟上报离线失败。"""
        raise ConnectionError("库暂时连不上")

    built[0].report_stopped = refuse
    await supervisor.stop()
    assert built[0].is_stopped is True


async def test_stop_renews_lease_before_draining_sessions(
    build_plan: Any,
) -> None:
    """验证关停排空会话前会先续期租约。Args: build_plan。"""
    lease = FakeLease()
    supervisor, built = _supervisor(lease, FakeFetcher([build_plan()]))
    await supervisor.tick()
    renewed_before_stop = lease.renewed
    observed_renewals: list[int] = []
    original_stop = built[0].stop

    async def recording_stop() -> None:
        """记录停止时累计的续期次数并调用原停止方法。"""
        observed_renewals.append(lease.renewed)
        await original_stop()

    built[0].stop = recording_stop
    await supervisor.stop()

    assert observed_renewals == [renewed_before_stop + 1]
    assert lease.released == 1
    assert supervisor.has_released_for_shutdown is True


async def test_stop_stands_down_unreported_when_pre_drain_renew_fails(
    build_plan: Any,
) -> None:
    """验证排空前续约失败时直接退出且不上报离线或冲刷快照。Args: build_plan。"""
    lease = FakeLease(answers=[True, False])
    flushed = 0
    discarded = 0

    def on_discard() -> None:
        """记录快照丢弃回调次数。"""
        nonlocal discarded
        discarded += 1

    async def on_flush() -> None:
        """记录快照冲刷回调次数。"""
        nonlocal flushed
        flushed += 1

    built: list[FakeSession] = []

    def builder(source: Any) -> FakeSession:
        """创建并记录测试会话替身。Args: source。"""
        session = FakeSession(source)
        built.append(session)
        return session

    supervisor = CollectSupervisor(
        lease=lease,
        plan=PlanStore(fetcher=FakeFetcher([build_plan()])),
        builder=builder,
        options=SupervisorOptions(
            plan_refresh_interval_s=0.0,
            snapshot=supervisor_module.SnapshotLifecycle(
                discard=on_discard, flush=on_flush
            ),
        ),
        clock=lambda: 0,
    )
    await supervisor.tick()
    await supervisor.stop()

    assert built[0].is_stopped is True
    assert built[0].reported_stopped == 0
    assert (discarded, flushed, lease.released) == (1, 0, 0)
    assert supervisor.has_released_for_shutdown is False

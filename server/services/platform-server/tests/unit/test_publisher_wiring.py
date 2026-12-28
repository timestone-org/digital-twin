"""publisher 角色装配、链路隔离与关停顺序契约测试。"""

from dataclasses import dataclass, field

import pytest

from platform_server import __main__ as main_module
from platform_server import publisher, worker
from platform_server.container import Container
from platform_server.publisher import (
    PublisherProcess,
    _publish_collect,
    _publish_dashboards,
    _publish_dataset,
    _reconcile_dashboards,
    build_runtime,
    run_until_stopped,
    selfcheck,
)
from platform_server.settings import ROLE_PUBLISHER, Settings
from unit.wiring_fakes import build_container, build_settings


def publisher_settings() -> Settings:
    """一份 publisher 角色的配置，不连任何依赖。"""
    return build_settings(role=ROLE_PUBLISHER, instance="publisher-1")


@dataclass
class FakeRuntime:
    """把停、drain、让租约三步记进共享账本。"""

    ledger: list[str]
    drained: list[float] = field(default_factory=list[float])

    async def run(self) -> None:
        """占位运行入口。"""
        return None  # noqa: RET501

    def stop(self) -> None:
        """记录停止步骤。"""
        self.ledger.append("stop")

    async def drain(self, timeout_s: float) -> None:
        """记录排空步骤与超时参数。

        Args: timeout_s。
        """
        self.ledger.append("drain")
        self.drained.append(timeout_s)

    async def release(self) -> None:
        """记录租约释放步骤。"""
        self.ledger.append("lease_released")


def build_process(ledger: list[str], *, wait: object) -> PublisherProcess:
    """一次 publisher 运行，循环换成记账假件。

    Args: ledger, wait。
    """
    return PublisherProcess(
        runtime=FakeRuntime(ledger),  # pyright: ignore[reportArgumentType]
        container=build_container(ledger, settings=publisher_settings()),
        wait=wait,  # pyright: ignore[reportArgumentType]
    )


async def _immediate() -> None:
    """立刻返回，代替真实的信号等待。"""
    return


async def _explode() -> None:
    """模拟等待期间的意外。"""
    raise RuntimeError("等待被打断")


@dataclass
class OneShotPublisher:
    """回一份固定报告的发布器。用来钉住两条链路各自的记账口径。"""

    report: object

    async def publish_once(self) -> object:
        """返回预设发布报告。"""
        return self.report


@dataclass(frozen=True)
class DashboardReport:
    """大屏链路单拍发布报告替身。"""

    dashboards: int
    items: int


@dataclass(frozen=True)
class CollectReport:
    """采集链路单拍发布报告替身。"""

    sources: int
    items: int


@dataclass(frozen=True)
class DatasetReport:
    """台账链路单拍发布报告替身。"""

    tables: int
    items: int


@dataclass
class SpyLogger:
    """记录 info 级事件名的日志测试替身。"""

    events: list[str] = field(default_factory=list[str])

    def info(self, event: str, message: str, **fields: object) -> None:
        """记录日志事件名并忽略附带字段。

        Args: event, message, fields。
        """
        del message, fields
        self.events.append(event)


def spy_on_logger(monkeypatch: pytest.MonkeyPatch) -> SpyLogger:
    """把 publisher 的日志器换成记账假件。

    Args: monkeypatch。
    """
    spy = SpyLogger()
    monkeypatch.setattr(publisher, "_logger", spy)
    return spy


async def test_the_dashboard_lane_logs_only_when_it_pushed_something(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证大屏链路仅在实际推送数据时记录日志事件。

    Args: monkeypatch。
    """
    spy = spy_on_logger(monkeypatch)
    await _publish_dashboards(  # pyright: ignore[reportArgumentType]
        OneShotPublisher(report=DashboardReport(dashboards=0, items=0))
    )
    assert spy.events == []

    await _publish_dashboards(  # pyright: ignore[reportArgumentType]
        OneShotPublisher(report=DashboardReport(dashboards=1, items=3))
    )
    assert spy.events == ["dashboard_values_published"]


async def test_the_collect_lane_logs_only_when_it_pushed_something(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证采集链路仅在实际推送数据时记录独立日志事件。

    Args: monkeypatch。
    """
    spy = spy_on_logger(monkeypatch)
    await _publish_collect(  # pyright: ignore[reportArgumentType]
        OneShotPublisher(report=CollectReport(sources=0, items=0))
    )
    assert spy.events == []

    await _publish_collect(  # pyright: ignore[reportArgumentType]
        OneShotPublisher(report=CollectReport(sources=1, items=2))
    )
    assert spy.events == ["collect_values_published"]


async def test_the_dataset_lane_logs_only_when_it_pushed_something(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证台账链路仅在实际推送变更事件时记录独立日志事件。

    Args: monkeypatch。
    """
    spy = spy_on_logger(monkeypatch)
    await _publish_dataset(  # pyright: ignore[reportArgumentType]
        OneShotPublisher(report=DatasetReport(tables=0, items=0))
    )
    assert spy.events == []

    await _publish_dataset(  # pyright: ignore[reportArgumentType]
        OneShotPublisher(report=DatasetReport(tables=1, items=1))
    )
    assert spy.events == ["dataset_events_published"]


async def test_the_dashboard_lane_reconciles_topics_before_grants() -> None:
    """验证大屏链路对账先登记主题再登记授权。"""
    ledger: list[str] = []

    @dataclass
    class Recording:
        """按名称记录对账调用顺序的替身。"""

        name: str

        async def reconcile(self) -> tuple[int, int]:
            """记录当前替身名称并返回零计数。"""
            ledger.append(self.name)
            return 0, 0

    await _reconcile_dashboards(
        Recording("topics"),  # pyright: ignore[reportArgumentType]
        Recording("grants"),  # pyright: ignore[reportArgumentType]
    )

    assert ledger == ["topics", "grants"]


def test_both_lanes_are_wired_and_named_apart() -> None:
    """验证装配出的三条发布链路名称彼此独立。"""
    runtime = build_runtime(build_container([], settings=publisher_settings()))
    lanes = runtime._lanes
    assert [lane.name for lane in lanes] == ["dashboard", "collect", "dataset"]


def test_resizing_a_lane_reaches_its_publisher() -> None:
    """验证调整链路单帧上限会更新支持分片的发布器配置。"""
    runtime = build_runtime(build_container([], settings=publisher_settings()))
    for lane in runtime._lanes:
        lane.resize(10)
        owner = (
            lane.forget_all.__self__
        )  # pyright: ignore[reportFunctionMemberAccess]
        if hasattr(owner, "options"):
            assert owner.options.max_items == 10


def test_the_publisher_takes_its_pace_from_config() -> None:
    """验证发布器节奏与节拍预算取自配置。"""
    container = build_container([], settings=publisher_settings())
    runtime = build_runtime(container)
    options = runtime._options
    assert options.window_s == 2.0
    assert options.reconcile_interval_s == 5.0
    assert options.tick_budget_s() == pytest.approx(15 * 0.8 - 2.0)


def test_the_shard_ceiling_stays_within_what_the_hub_accepts() -> None:
    """验证默认分片上限不超过中心服务可接收范围。"""
    settings = publisher_settings()
    assert settings.publish_max_items <= 500


def test_the_lease_lives_longer_than_the_window_that_renews_it() -> None:
    """验证租约有效期大于单拍续租窗口。"""
    settings = publisher_settings()
    assert settings.publish_lease_ttl_s * 1000 > settings.publish_window_ms


async def test_the_selfcheck_only_logs_and_never_blocks_startup() -> None:
    """验证自检不会关闭或释放容器资源。"""
    ledger: list[str] = []
    await selfcheck(build_container(ledger, settings=publisher_settings()))
    assert ledger == []


async def test_shutdown_stops_intake_then_drains_then_yields_the_lease() -> (
    None
):
    """验证关停顺序为停止、排空、让租约并释放资源。"""
    ledger: list[str] = []
    process = build_process(ledger, wait=_immediate)
    await run_until_stopped(process, drain_timeout_s=1.5)
    assert ledger == [
        "stop",
        "drain",
        "lease_released",
        "stream",
        "cache",
        "command_bus",
        "pubsub",
        "snapshots",
        "lease",
        "ac_source",
        "history_database",
        "viewer_database",
        "database",
    ]


async def test_the_lease_is_handed_back_before_any_pool_closes() -> None:
    """验证让出租约早于数据库等连接池关闭。"""
    ledger: list[str] = []
    await run_until_stopped(
        build_process(ledger, wait=_immediate), drain_timeout_s=1.5
    )
    assert ledger.index("lease_released") < ledger.index("database")


async def test_resources_are_released_even_when_the_wait_blows_up() -> None:
    """验证等待过程抛异常时仍会释放租约与资源。"""
    ledger: list[str] = []
    with pytest.raises(RuntimeError):
        await run_until_stopped(
            build_process(ledger, wait=_explode), drain_timeout_s=0.1
        )
    assert ledger[-1] == "database"
    assert "lease_released" in ledger


async def test_the_drain_budget_comes_from_config() -> None:
    """验证排空超时参数原样传递给运行时。"""
    ledger: list[str] = []
    process = build_process(ledger, wait=_immediate)
    await run_until_stopped(process, drain_timeout_s=2.5)
    runtime = process.runtime
    assert isinstance(runtime, FakeRuntime)
    assert runtime.drained == [2.5]


async def test_serving_wires_the_container_and_shuts_it_down(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证入口函数装配容器并在退出时执行有序关停。

    Args: monkeypatch。
    """
    ledger: list[str] = []
    container: Container = build_container(
        ledger, settings=publisher_settings()
    )
    monkeypatch.setattr(publisher, "build_container", lambda _: container)
    monkeypatch.setattr(
        publisher, "build_runtime", lambda _: FakeRuntime(ledger)
    )
    await publisher.serve(publisher_settings(), wait=_immediate)
    assert ledger[:3] == ["stop", "drain", "lease_released"]


async def test_serving_closes_container_when_selfcheck_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发布角色启动自检失败时释放已装配容器资源。Args: monkeypatch。"""
    ledger: list[str] = []
    container: Container = build_container(
        ledger, settings=publisher_settings()
    )

    async def broken_selfcheck(_container: Container) -> None:
        """模拟自检阶段异常中断。Args: _container。"""
        raise RuntimeError("selfcheck failed")

    monkeypatch.setattr(publisher, "build_container", lambda _: container)
    monkeypatch.setattr(publisher, "selfcheck", broken_selfcheck)
    with pytest.raises(RuntimeError, match="selfcheck failed"):
        await publisher.serve(publisher_settings(), wait=_immediate)
    assert "viewer_database" in ledger
    assert ledger[-1] == "database"


def test_the_publisher_role_runs_the_loop_not_uvicorn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 publisher 角色启动发布循环而不启动 HTTP 服务。

    Args: monkeypatch。
    """
    started: list[str] = []
    monkeypatch.setattr(
        main_module, "load_settings_or_exit", lambda _: publisher_settings()
    )
    monkeypatch.setattr(publisher, "run", lambda _: started.append("publisher"))
    monkeypatch.setattr(worker, "run", lambda _: started.append("worker"))
    monkeypatch.setattr(
        main_module, "serve_http", lambda _: started.append("http")
    )
    main_module.main()
    assert started == ["publisher"]

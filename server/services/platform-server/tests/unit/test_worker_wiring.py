"""worker 角色装配、启动校验与关停顺序契约测试。"""

import asyncio
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import cast

import pytest

from platform_server import __main__ as main_module
from platform_server import worker
from platform_server.apps.assets.services.compress_runtime import (
    CompressorRuntime,
)
from platform_server.apps.hvac.services.ac_model_worker import (
    TrainingConsumer,
)
from platform_server.apps.hvac.services.ac_startup_worker import (
    ShardConsumer,
)
from platform_server.container import Container
from platform_server.settings import ROLE_API, ROLE_WORKER, Settings
from platform_server.worker import (
    Consumer,
    LeaseHolder,
    WorkerRuntime,
    build_consumer,
    build_trainer,
    run_until_stopped,
    selfcheck,
)
from unit.wiring_fakes import build_container as build_wiring_container
from unit.wiring_fakes import build_settings as build_wiring_settings

PLACEHOLDER = "worker-test"  # 配置占位值


@dataclass
class FakeConsumer:
    """记下停与 drain 的先后，其余什么都不做。"""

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


@dataclass
class FakeLeaseholder:
    """记下让位的时机。"""

    ledger: list[str]

    async def release(self) -> None:
        """记录租约释放步骤。"""
        self.ledger.append("released")


def build_settings() -> Settings:
    """一份能构造出来的 worker 配置，不连任何依赖。"""
    return build_wiring_settings(role=ROLE_WORKER)


def build_container(ledger: list[str]) -> Container:
    """一个装着假依赖的组合根。

    Args: ledger。
    """
    return build_wiring_container(ledger, settings=build_settings())


def test_the_consumer_takes_its_identity_from_config() -> None:
    """流名、消费组与消费者名都由配置决定，多副本各认各的。"""
    consumer = build_consumer(build_container([]))
    options = consumer._options
    assert options.target.stream == "platform:ac-startup:shards"
    assert options.target.group == "ac-startup-workers"
    assert options.target.consumer == "worker-1"
    assert options.prefetch == 1
    assert options.shard_timeout_s == 300.0


def test_the_trainer_takes_its_identity_from_config() -> None:
    """训练消费循环的流名、消费组与时区都由配置决定。"""
    trainer = build_trainer(build_container([]))
    options = trainer._options
    assert options.target.stream == "platform:ac-model:train"
    assert options.target.group == "ac-model-trainers"
    assert options.target.consumer == "worker-1"
    assert options.timezone == "Asia/Shanghai"
    assert options.train_timeout_s == 900.0


def test_the_shard_budget_exceeds_the_sum_of_its_source_queries() -> None:
    """验证单分片超时预算大于内部外部查询超时总和。"""
    settings = build_settings()
    six_units = settings.sqlserver_query_timeout_s * 6
    assert settings.acstartup_shard_timeout_s > six_units


async def test_the_selfcheck_only_logs_and_never_blocks_startup() -> None:
    """依赖不可达不阻断 worker 启动，它只是没活干。"""
    ledger: list[str] = []
    container = build_container(ledger)
    await selfcheck(container)
    assert ledger == []


async def test_shutdown_stops_intake_then_drains_then_releases() -> None:
    """验证关停顺序为停止、排空、释放租约并关闭资源。"""
    ledger: list[str] = []
    container = build_container(ledger)
    consumer = FakeConsumer(ledger)
    await run_until_stopped(
        WorkerRuntime(
            consumers=(cast(Consumer, consumer),),
            leaseholders=(),
            container=container,
            wait=_immediate,
        ),
        drain_timeout_s=1.5,
    )
    assert ledger == [
        "stop",
        "drain",
        "stream",
        "cache",
        "command_bus",
        "pubsub",
        "snapshots",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease_redis",
        "ac_source",
        "history_database",
        "database",
    ]
    assert consumer.drained == [1.5]


async def test_every_consumer_stops_before_any_resource_closes() -> None:
    """两条消费循环都要先停干净，然后才轮到资源。"""
    ledger: list[str] = []
    container = build_container(ledger)
    first = FakeConsumer(ledger)
    second = FakeConsumer(ledger)
    await run_until_stopped(
        WorkerRuntime(
            consumers=(cast(Consumer, first), cast(Consumer, second)),
            leaseholders=(),
            container=container,
            wait=_immediate,
        ),
        drain_timeout_s=1.5,
    )
    assert ledger[:2] == ["stop", "stop"]
    assert sorted(ledger[2:4]) == ["drain", "drain"]
    assert ledger[4:] == [
        "stream",
        "cache",
        "command_bus",
        "pubsub",
        "snapshots",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease_redis",
        "ac_source",
        "history_database",
        "database",
    ]


async def test_resources_are_released_even_when_the_wait_blows_up() -> None:
    """等待期间抛异常也要照常收摊，否则连接池会随进程一起泄漏。"""
    ledger: list[str] = []
    with pytest.raises(RuntimeError):
        await run_until_stopped(
            WorkerRuntime(
                consumers=(cast(Consumer, FakeConsumer(ledger)),),
                leaseholders=(),
                container=build_container(ledger),
                wait=_explode,
            ),
            drain_timeout_s=0.1,
        )
    assert ledger == [
        "stop",
        "drain",
        "stream",
        "cache",
        "command_bus",
        "pubsub",
        "snapshots",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease_redis",
        "ac_source",
        "history_database",
        "database",
    ]


async def test_the_lease_is_handed_back_before_any_resource_closes() -> None:
    """验证让出租约发生在排空之后且早于资源关闭。"""
    ledger: list[str] = []
    container = build_container(ledger)
    holder = FakeLeaseholder(ledger)
    await run_until_stopped(
        WorkerRuntime(
            consumers=(cast(Consumer, FakeConsumer(ledger)),),
            leaseholders=(cast(LeaseHolder, holder),),
            container=container,
            wait=_immediate,
        ),
        drain_timeout_s=0.1,
    )
    assert ledger.index("released") < ledger.index("lease_redis")
    assert ledger.index("released") < ledger.index("database")
    assert ledger.index("drain") < ledger.index("released")


async def _immediate() -> None:
    """立刻返回，代替真实的信号等待。"""
    return


async def _explode() -> None:
    """模拟等待期间的意外。"""
    raise RuntimeError("等待被打断")


async def test_serving_wires_the_container_and_shuts_it_down(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """装配容器并在收到信号后按序收摊。

    Args: monkeypatch, tmp_path。
    """
    ledger: list[str] = []
    container = build_container(ledger)
    monkeypatch.setattr(worker, "build_container", lambda _: container)
    monkeypatch.setattr(
        worker,
        "build_consumer",
        lambda _: cast(ShardConsumer, FakeConsumer(ledger)),
    )

    def fake_trainer(_: Container) -> TrainingConsumer:
        """返回记账训练消费者替身。

        Args: _。
        """
        return cast(TrainingConsumer, FakeConsumer(ledger))

    monkeypatch.setattr(worker, "build_trainer", fake_trainer)
    script = tmp_path / "compress-model.mjs"
    script.touch()
    settings = build_settings().model_copy(
        update={
            "assetcompress_node": sys.executable,
            "assetcompress_script": str(script),
        }
    )

    def unexpected_index(*_args: object) -> None:
        """被误调用时直接失败的索引装配守卫。

        Args: _args。
        """
        pytest.fail("无 AI 进程不应装配点位索引消费者")

    assert container.ai is None
    monkeypatch.setattr(worker, "PointIndexWorker", unexpected_index)
    await worker.serve(settings, wait=_immediate)
    assert ledger[:2] == ["stop", "stop"]
    assert sorted(ledger[2:4]) == ["drain", "drain"]
    assert ledger[4:9] == ["lease_released"] * 5
    assert ledger[9:] == [
        "stream",
        "cache",
        "command_bus",
        "pubsub",
        "snapshots",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease",
        "lease_redis",
        "ac_source",
        "history_database",
        "database",
    ]


def test_compressor_uses_validated_absolute_paths(tmp_path: Path) -> None:
    """验证压缩消费者沿用校验后的工具与脚本路径。

    Args: tmp_path。
    """
    runtime = CompressorRuntime(
        node="C:/Node/node.exe", script=tmp_path / "tool.mjs"
    )

    consumer = worker.build_model_compressor(build_container([]), runtime)

    assert consumer._options.node == "C:/Node/node.exe"
    assert consumer._options.script == tmp_path / "tool.mjs"


@pytest.mark.parametrize(
    ("node", "script", "variable"),
    [
        ("missing-node.exe", "auto", "PLATFORM_ASSETCOMPRESS_NODE"),
        (sys.executable, "missing.mjs", "PLATFORM_ASSETCOMPRESS_SCRIPT"),
    ],
)
async def test_missing_compression_tool_fails_before_resources_start(
    monkeypatch: pytest.MonkeyPatch, node: str, script: str, variable: str
) -> None:
    """验证缺失压缩工具时在资源启动前报错退出。

    Args: monkeypatch, node, script, variable。
    """
    started: list[bool] = []
    monkeypatch.setattr(
        worker, "build_container", lambda _: started.append(True)
    )
    settings = build_settings().model_copy(
        update={"assetcompress_node": node, "assetcompress_script": script}
    )

    with pytest.raises(RuntimeError, match=variable):
        await worker.serve(settings, wait=_immediate)

    assert started == []


async def test_prepare_worker_closes_container_on_startup_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证启动参数加载失败时立即释放已装配容器资源。Args: monkeypatch。"""
    ledger: list[str] = []
    container = build_container(ledger)

    async def broken_tuned(_container: Container) -> Container:
        """模拟启动参数读取异常。Args: _container。"""
        raise RuntimeError("startup params failed")

    monkeypatch.setattr(worker, "tuned_worker", broken_tuned)
    with pytest.raises(RuntimeError, match="startup params failed"):
        await worker._prepare_worker(container)
    assert "lease_redis" in ledger
    assert ledger[-1] == "database"


def test_the_worker_role_runs_the_consumer_not_uvicorn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 worker 角色启动消费循环而不启动 HTTP 服务。

    Args: monkeypatch。
    """
    started: list[str] = []
    settings = build_settings()
    monkeypatch.setattr(
        main_module, "load_settings_or_exit", lambda _: settings
    )
    monkeypatch.setattr(worker, "run", lambda _: started.append("worker"))
    monkeypatch.setattr(
        main_module, "serve_http", lambda _: started.append("http")
    )
    main_module.main()
    assert started == ["worker"]


def test_the_api_role_serves_http(monkeypatch: pytest.MonkeyPatch) -> None:
    """验证 api 角色仅启动 HTTP 服务。

    Args: monkeypatch。
    """
    started: list[str] = []
    settings = build_wiring_settings(role=ROLE_API)
    monkeypatch.setattr(
        main_module, "load_settings_or_exit", lambda _: settings
    )
    monkeypatch.setattr(worker, "run", lambda _: started.append("worker"))
    monkeypatch.setattr(
        main_module, "serve_http", lambda _: started.append("http")
    )
    main_module.main()
    assert started == ["http"]


async def test_report_group_startup_failure_exits_worker_instead_of_hanging(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证报告消费组初始化失败时退出进程并释放资源。

    Args: monkeypatch。
    """
    ledger: list[str] = []
    container = build_container(ledger)

    async def unavailable_group(_target: object) -> None:
        """模拟消费组初始化失败。

        Args: _target。
        """
        raise RuntimeError("queue unavailable at startup")

    monkeypatch.setattr(
        container.stream, "ensure_group", unavailable_group, raising=False
    )
    pool = worker.WordPool()
    try:
        report = worker._report_consumers(container, pool)[0]
        with pytest.raises(RuntimeError, match="queue unavailable at startup"):
            async with asyncio.timeout(0.2):
                await run_until_stopped(
                    WorkerRuntime(
                        consumers=(report,),
                        leaseholders=(),
                        container=container,
                        wait=_never_terminate,
                    ),
                    drain_timeout_s=0.1,
                )
    finally:
        pool.close()
    assert ledger[-1] == "database"


async def test_consumer_unexpected_return_exits_worker() -> None:
    """常驻消费循环提前返回也必须暴露为失败。"""
    ledger: list[str] = []
    with pytest.raises(RuntimeError, match="consumer exited unexpectedly"):
        async with asyncio.timeout(0.2):
            await run_until_stopped(
                WorkerRuntime(
                    consumers=(FakeConsumer(ledger),),
                    leaseholders=(),
                    container=build_container(ledger),
                    wait=_never_terminate,
                ),
                drain_timeout_s=0.1,
            )
    assert ledger[-1] == "database"


async def _never_terminate() -> None:
    """持续等待外部关停信号。"""
    await asyncio.Event().wait()

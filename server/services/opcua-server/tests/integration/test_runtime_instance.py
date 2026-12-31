"""验证运行实例的生命周期、端口监听探测、会话追踪与值读写契约。"""

import asyncio
import contextlib
import logging
import socket
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from uuid import uuid4

import pytest
from asyncua import Client

from opcua_server.apps.instance.errors import (
    InstanceAlreadyRunning,
    InstanceNotRunning,
    InstanceStartFailed,
    NodeNotFound,
    NodeNotWritable,
    NodeValueRejected,
)
from opcua_server.apps.instance.runtime.addressspace import (
    CUSTOM_NAMESPACE_INDEX,
    NodeDefinition,
)
from opcua_server.apps.instance.runtime.instance import (
    LISTEN_READY_BUDGET_S,
    LOOPBACK,
    InstanceSpec,
    RunningInstance,
    SecurityProfile,
)
from opcua_server.apps.instance.runtime.pki import PkiStore

CONDITION_TIMEOUT_S = 5.0  # 条件等待超时时间
CONDITION_POLL_S = 0.02  # 条件等待轮询间隔

OPEN_PROFILE = SecurityProfile(  # 开放匿名测试安全配置
    allow_anonymous=True, allow_insecure_transport=True
)

TEMPERATURE = NodeDefinition(  # 可写温度测试节点
    identifier="plant.temperature",
    browse_name="Temperature",
    data_type="double",
    initial_value=20.5,
)
NAMEPLATE = NodeDefinition(  # 只读铭牌测试节点
    identifier="plant.nameplate",
    browse_name="Nameplate",
    data_type="string",
    initial_value="P-01",
    is_writable=False,
)


def _free_port() -> int:
    """获取当前可用的回环监听端口。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind((LOOPBACK, 0))
        return int(probe.getsockname()[1])


async def _eventually(predicate: Callable[[], bool]) -> bool:
    """轮询等待条件成立直到超时。

    Args: predicate。
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + CONDITION_TIMEOUT_S
    while loop.time() < deadline:
        if predicate():
            return True
        await asyncio.sleep(CONDITION_POLL_S)
    return predicate()


def _spec(port: int, *, nodes: tuple[NodeDefinition, ...]) -> InstanceSpec:
    """构造测试运行实例规格。

    Args: port, nodes。
    """
    return InstanceSpec(
        instance_id=uuid4(),
        name="plant-a",
        port=port,
        namespace_uri="urn:digitaltwin:test",
        host=LOOPBACK,
        nodes=nodes,
        security=OPEN_PROFILE,
    )


@pytest.fixture
def pki(tmp_path: Path) -> PkiStore:
    """提供使用临时目录的证书存储。

    Args: tmp_path。
    """
    return PkiStore(tmp_path, valid_days=30)


@pytest.fixture
async def instance(pki: PkiStore) -> AsyncIterator[RunningInstance]:
    """启动预置温度与铭牌节点的测试实例并在结束后停止。

    Args: pki。
    """
    running = RunningInstance(
        _spec(_free_port(), nodes=(TEMPERATURE, NAMEPLATE)), pki=pki
    )
    await running.start()
    try:
        yield running
    finally:
        await running.stop()


async def test_started_instance_is_really_listening(
    instance: RunningInstance,
) -> None:
    """验证已启动实例的端口处于真实监听状态。

    Args: instance。
    """
    assert await instance.is_listening()


async def test_stopped_instance_stops_listening(pki: PkiStore) -> None:
    """验证停止实例后端口不再监听。

    Args: pki。
    """
    running = RunningInstance(_spec(_free_port(), nodes=()), pki=pki)
    await running.start()
    await running.stop()
    assert not await running.is_listening()


async def test_a_probe_that_times_out_is_not_read_as_stopped(
    instance: RunningInstance, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证单次探测超时不会误判运行中实例为已停止。

    Args: instance, monkeypatch。
    """
    opened = asyncio.open_connection
    attempts = 0

    async def hang_once(
        host: str | None = None, port: int | None = None
    ) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        """首次连接挂起以模拟超时，后续正常建立连接。

        Args: host, port。
        """
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            await asyncio.Event().wait()
        return await opened(host, port)

    monkeypatch.setattr(asyncio, "open_connection", hang_once)
    assert await instance.is_listening(timeout_s=0.05) is True
    assert attempts == 2


async def test_a_refused_port_costs_only_one_probe(pki: PkiStore) -> None:
    """验证连接被拒时仅探测一次并快速返回未监听。

    Args: pki。
    """
    running = RunningInstance(_spec(_free_port(), nodes=()), pki=pki)
    await running.start()
    await running.stop()
    loop = asyncio.get_running_loop()
    began = loop.time()
    assert not await running.is_listening()
    assert loop.time() - began < LISTEN_READY_BUDGET_S


async def test_stopping_twice_is_a_no_op(pki: PkiStore) -> None:
    """验证重复停止实例为空操作。

    Args: pki。
    """
    running = RunningInstance(_spec(_free_port(), nodes=()), pki=pki)
    await running.start()
    await running.stop()
    await running.stop()
    assert not await running.is_listening()


async def test_starting_twice_is_rejected(instance: RunningInstance) -> None:
    """验证重复启动运行中实例会被拒绝。

    Args: instance。
    """
    with pytest.raises(InstanceAlreadyRunning):
        await instance.start()


async def test_second_instance_on_a_taken_port_fails_loudly(
    instance: RunningInstance, pki: PkiStore
) -> None:
    """验证端口已被占用时启动失败且不残留运行状态。

    Args: instance, pki。
    """
    clash = RunningInstance(_spec(instance.spec.port, nodes=()), pki=pki)
    with pytest.raises(InstanceStartFailed):
        await clash.start()
    assert clash.node_identifiers() == []
    with pytest.raises(InstanceNotRunning):
        await clash.read_value("anything")


async def test_nodes_are_reachable_by_their_pinned_node_id(
    instance: RunningInstance,
) -> None:
    """验证节点可通过固定命名空间索引与标识访问。

    Args: instance。
    """
    async with Client(url=instance.spec.endpoint_url()) as client:
        node = client.get_node(
            f"ns={CUSTOM_NAMESPACE_INDEX};s={TEMPERATURE.identifier}"
        )
        assert await node.read_value() == pytest.approx(20.5)


async def test_write_is_visible_to_a_connected_client(
    instance: RunningInstance,
) -> None:
    """验证管理面写入的节点值对已连接客户端可见。

    Args: instance。
    """
    await instance.write_value(TEMPERATURE.identifier, 31.25)
    async with Client(url=instance.spec.endpoint_url()) as client:
        node = client.get_node(
            f"ns={CUSTOM_NAMESPACE_INDEX};s={TEMPERATURE.identifier}"
        )
        assert await node.read_value() == pytest.approx(31.25)


async def test_read_value_round_trips(instance: RunningInstance) -> None:
    """验证节点写入值后可原样回读。

    Args: instance。
    """
    await instance.write_value(TEMPERATURE.identifier, 7.5)
    assert await instance.read_value(TEMPERATURE.identifier) == pytest.approx(
        7.5
    )


async def test_write_of_a_wrong_type_is_rejected(
    instance: RunningInstance,
) -> None:
    """验证向节点写入错误数据类型会被拒绝。

    Args: instance。
    """
    with pytest.raises(NodeValueRejected):
        await instance.write_value(TEMPERATURE.identifier, "热")


async def test_read_only_node_rejects_writes(
    instance: RunningInstance,
) -> None:
    """验证只读节点拒绝管理面写入。

    Args: instance。
    """
    with pytest.raises(NodeNotWritable):
        await instance.write_value(NAMEPLATE.identifier, "P-02")


async def test_unknown_node_is_reported(instance: RunningInstance) -> None:
    """验证读取未知节点时抛出未找到错误。

    Args: instance。
    """
    with pytest.raises(NodeNotFound):
        await instance.read_value("nope")


async def test_values_are_not_persisted_across_restarts(
    pki: PkiStore,
) -> None:
    """验证运行期写入值不会在重启后持久化。

    Args: pki。
    """
    port = _free_port()
    spec = _spec(port, nodes=(TEMPERATURE,))
    first = RunningInstance(spec, pki=pki)
    await first.start()
    await first.write_value(TEMPERATURE.identifier, 99.0)
    await first.stop()

    second = RunningInstance(spec, pki=pki)
    await second.start()
    try:
        assert await second.read_value(TEMPERATURE.identifier) == pytest.approx(
            20.5
        )
    finally:
        await second.stop()


async def test_node_access_on_a_stopped_instance_is_rejected(
    pki: PkiStore,
) -> None:
    """验证访问未运行实例的节点时抛出未运行错误。

    Args: pki。
    """
    running = RunningInstance(
        _spec(_free_port(), nodes=(TEMPERATURE,)), pki=pki
    )
    with pytest.raises(InstanceNotRunning):
        await running.read_value(TEMPERATURE.identifier)


async def test_connected_client_shows_up_as_a_session(
    instance: RunningInstance,
) -> None:
    """验证已连接客户端被记录为活跃会话并包含对端地址。

    Args: instance。
    """
    async with Client(url=instance.spec.endpoint_url()):
        assert await _eventually(lambda: instance.registry.count() == 1)
        record = instance.sessions()[0]
        assert record.peer.startswith(LOOPBACK)


async def test_disconnected_client_leaves_no_session(
    instance: RunningInstance,
) -> None:
    """验证客户端断开后活跃会话列表归零。

    Args: instance。
    """
    async with Client(url=instance.spec.endpoint_url()):
        assert await _eventually(lambda: instance.registry.count() == 1)
    assert await _eventually(lambda: instance.registry.count() == 0)


async def test_sessions_of_two_instances_do_not_mix(
    instance: RunningInstance, pki: PkiStore
) -> None:
    """验证不同实例之间的会话计数相互隔离。

    Args: instance, pki。
    """
    other = RunningInstance(_spec(_free_port(), nodes=()), pki=pki)
    await other.start()
    try:
        async with Client(url=instance.spec.endpoint_url()):
            assert await _eventually(lambda: instance.registry.count() == 1)
            assert other.registry.count() == 0
    finally:
        await other.stop()


async def test_node_identifiers_are_listed(
    instance: RunningInstance,
) -> None:
    """验证实例可列出全部节点标识。

    Args: instance。
    """
    assert instance.node_identifiers() == [
        NAMEPLATE.identifier,
        TEMPERATURE.identifier,
    ]


async def test_stopped_instance_forgets_its_nodes(pki: PkiStore) -> None:
    """验证停止实例后节点标识列表清空。

    Args: pki。
    """
    running = RunningInstance(
        _spec(_free_port(), nodes=(TEMPERATURE,)), pki=pki
    )
    await running.start()
    await running.stop()
    assert running.node_identifiers() == []


async def test_duplicate_identifiers_are_rejected(pki: PkiStore) -> None:
    """验证启动包含重复节点标识的实例时被拒绝。

    Args: pki。
    """
    twin = NodeDefinition(
        identifier=TEMPERATURE.identifier,
        browse_name="Other",
        data_type="int32",
    )
    running = RunningInstance(
        _spec(_free_port(), nodes=(TEMPERATURE, twin)), pki=pki
    )
    with pytest.raises(Exception, match="重复"):
        await running.start()
    with contextlib.suppress(Exception):
        await running.stop()


@pytest.mark.parametrize(
    ("valid_days", "is_warned"), [(10, True), (825, False)], ids=["near", "far"]
)
async def test_a_certificate_near_expiry_is_warned_at_start(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
    valid_days: int,
    is_warned: bool,
) -> None:
    """验证证书临近过期时启动过程输出告警日志。

    Args: tmp_path, caplog, valid_days, is_warned。
    """
    running = RunningInstance(
        _spec(_free_port(), nodes=(TEMPERATURE,)),
        pki=PkiStore(tmp_path, valid_days=valid_days),
    )
    with caplog.at_level(logging.WARNING):
        await running.start()
    try:
        assert running.certificate is not None
        warned = [
            record
            for record in caplog.records
            if record.getMessage() == "opcua_server_cert_expiring"
        ]
        assert bool(warned) is is_warned
    finally:
        await running.stop()


async def test_non_ascii_hostname_starts_cleanly(
    pki: PkiStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证宿主机名为非 ASCII 字符时实例仍可正常启动。

    Args: pki, monkeypatch。
    """
    monkeypatch.setattr(socket, "gethostname", lambda: "运维主机.local")
    running = RunningInstance(
        _spec(_free_port(), nodes=(TEMPERATURE,)), pki=pki
    )
    await running.start()
    try:
        assert await running.is_listening()
    finally:
        await running.stop()


async def test_unexpected_assemble_failure_is_wrapped_as_start_failed(
    pki: PkiStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证装配阶段未知异常包装为启动失败并清理状态。

    Args: pki, monkeypatch。
    """
    running = RunningInstance(
        _spec(_free_port(), nodes=(TEMPERATURE,)), pki=pki
    )

    async def _boom(_server: object) -> None:
        """模拟证书装配阶段抛出异常。

        Args: _server。
        """
        raise ValueError("bad cert material")

    monkeypatch.setattr(running, "_apply_certificate", _boom)
    with pytest.raises(InstanceStartFailed):
        await running.start()
    assert running.node_identifiers() == []
    assert running.certificate is None


async def test_cancellation_during_watch_stops_bound_server(
    pki: PkiStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证值监听任务被取消时关闭监听端口并清理状态。

    Args: pki, monkeypatch。
    """
    port = _free_port()
    running = RunningInstance(
        _spec(port, nodes=(TEMPERATURE,)),
        pki=pki,
        on_value_change=lambda _change: None,
    )

    async def _cancel_watch(*_args: object, **_kwargs: object) -> None:
        """模拟值监听过程收到取消信号。

        Args: _args, _kwargs。
        """
        raise asyncio.CancelledError

    assert running._watcher is not None
    monkeypatch.setattr(running._watcher, "watch", _cancel_watch)
    with pytest.raises(asyncio.CancelledError):
        await running.start()
    assert running.node_identifiers() == []
    assert running.certificate is None
    assert not await running.is_listening()

"""验证多实例管理器的数量上限、端口记账、并发启停与故障隔离契约。"""

import asyncio
import contextlib
import socket
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from asyncua import Server

from opcua_server.apps.instance.errors import (
    InstanceLimitReached,
    InstanceNotFound,
    InstanceStartFailed,
    PortPoolExhausted,
)
from opcua_server.apps.instance.runtime.instance import (
    LOOPBACK,
    InstanceSpec,
    SecurityProfile,
)
from opcua_server.apps.instance.runtime.pki import PkiStore
from opcua_server.apps.instance.runtime.ports import PortAllocator
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.runtime.valuewatch import ValueWatcher

OPEN_PROFILE = SecurityProfile(  # 允许匿名与明文传输的测试安全配置
    allow_anonymous=True, allow_insecure_transport=True
)


def _free_ports(count: int) -> tuple[int, ...]:
    """申请指定数量的当前空闲端口。Args: count。"""
    holders = [
        socket.socket(socket.AF_INET, socket.SOCK_STREAM) for _ in range(count)
    ]
    try:
        ports: list[int] = []
        for holder in holders:
            holder.bind((LOOPBACK, 0))
            ports.append(int(holder.getsockname()[1]))
        return tuple(ports)
    finally:
        for holder in holders:
            holder.close()


@contextlib.contextmanager
def _occupied(port: int) -> Iterator[None]:
    """在池外占用指定端口以模拟端口冲突。Args: port。"""
    holder = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    holder.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    holder.bind((LOOPBACK, port))
    holder.listen(1)
    try:
        yield
    finally:
        holder.close()


def _spec(port: int, name: str = "plant") -> InstanceSpec:
    """构造测试用实例运行规格。Args: port, name。"""
    return InstanceSpec(
        instance_id=uuid4(),
        name=name,
        port=port,
        namespace_uri="urn:digitaltwin:test",
        host=LOOPBACK,
        security=OPEN_PROFILE,
    )


def supervisor_port(supervisor: InstanceSupervisor, index: int) -> int:
    """返回管理器端口池中指定下标的端口。Args: supervisor, index。"""
    return supervisor_pool(supervisor)[index]


def supervisor_pool(supervisor: InstanceSupervisor) -> tuple[int, ...]:
    """返回管理器的可用端口池。Args: supervisor。"""
    return supervisor.ports.pool


@pytest.fixture
async def supervisor(tmp_path: Path) -> AsyncIterator[InstanceSupervisor]:
    """提供带三个空闲端口的多实例管理器并在用例结束后停止。Args: tmp_path。"""
    running = InstanceSupervisor(
        ports=PortAllocator(_free_ports(3)),
        pki=PkiStore(tmp_path, valid_days=30),
        max_instances=2,
    )
    try:
        yield running
    finally:
        await running.stop_all()


async def test_started_instance_is_tracked(
    supervisor: InstanceSupervisor,
) -> None:
    """验证已启动实例会被管理器记录在运行列表中。Args: supervisor。"""
    spec = _spec(supervisor_port(supervisor, 0))
    await supervisor.start(spec)
    assert supervisor.running_ids() == [spec.instance_id]


async def test_starting_the_same_instance_twice_returns_the_same_object(
    supervisor: InstanceSupervisor,
) -> None:
    """验证重复启动同一实例返回相同运行对象。Args: supervisor。"""
    spec = _spec(supervisor_port(supervisor, 0))
    first = await supervisor.start(spec)
    assert await supervisor.start(spec) is first


async def test_limit_is_enforced(supervisor: InstanceSupervisor) -> None:
    """验证超出实例数量上限时启动请求被拒绝。Args: supervisor。"""
    await supervisor.start(_spec(supervisor_port(supervisor, 0), "a"))
    await supervisor.start(_spec(supervisor_port(supervisor, 1), "b"))
    with pytest.raises(InstanceLimitReached):
        await supervisor.start(_spec(supervisor_port(supervisor, 2), "c"))


async def test_requesting_an_assigned_port_is_rejected_before_binding(
    supervisor: InstanceSupervisor,
) -> None:
    """验证请求已分配端口会在绑定前被拒绝。Args: supervisor。"""
    taken = supervisor_port(supervisor, 0)
    await supervisor.start(_spec(taken, "a"))
    with pytest.raises(PortPoolExhausted):
        await supervisor.start(_spec(taken, "b"))


async def test_failed_start_returns_the_port_to_the_pool(
    supervisor: InstanceSupervisor,
) -> None:
    """验证启动失败后端口会归还给端口池。Args: supervisor。"""
    port = supervisor_port(supervisor, 0)
    spec = _spec(port, "a")
    with _occupied(port), pytest.raises(InstanceStartFailed):
        await supervisor.start(spec)
    reusable = uuid4()
    assert supervisor.ports.reserve(reusable, port) == port
    supervisor.ports.release(reusable)


async def test_failed_start_is_not_tracked(
    supervisor: InstanceSupervisor,
) -> None:
    """验证启动失败的实例不会被记为运行中。Args: supervisor。"""
    port = supervisor_port(supervisor, 0)
    spec = _spec(port, "a")
    with _occupied(port), pytest.raises(InstanceStartFailed):
        await supervisor.start(spec)
    assert supervisor.find(spec.instance_id) is None


async def test_stop_releases_the_port(
    supervisor: InstanceSupervisor,
) -> None:
    """验证停止实例后会释放其占用的端口与记录。Args: supervisor。"""
    port = supervisor_port(supervisor, 0)
    spec = _spec(port)
    await supervisor.start(spec)
    await supervisor.stop(spec.instance_id)
    reusable = uuid4()
    assert supervisor.ports.reserve(reusable, port) == port
    supervisor.ports.release(reusable)
    assert supervisor.count() == 0


async def test_stopping_an_unknown_instance_is_a_no_op(
    supervisor: InstanceSupervisor,
) -> None:
    """验证停止未知实例时保持幂等无操作。Args: supervisor。"""
    await supervisor.stop(uuid4())
    assert supervisor.count() == 0


async def test_get_raises_for_unknown_instance(
    supervisor: InstanceSupervisor,
) -> None:
    """验证查询未知实例时抛出未找到异常。Args: supervisor。"""
    with pytest.raises(InstanceNotFound):
        supervisor.get(uuid4())


async def test_find_returns_none_for_unknown_instance(
    supervisor: InstanceSupervisor,
) -> None:
    """验证查找未知实例时返回空值。Args: supervisor。"""
    assert supervisor.find(uuid4()) is None


async def test_stop_all_clears_everything(
    supervisor: InstanceSupervisor,
) -> None:
    """验证全部停止后清空所有实例记录与端口占用。Args: supervisor。"""
    first_port = supervisor_port(supervisor, 0)
    second_port = supervisor_port(supervisor, 1)
    await supervisor.start(_spec(first_port, "a"))
    await supervisor.start(_spec(second_port, "b"))
    await supervisor.stop_all()
    assert supervisor.count() == 0
    for port in (first_port, second_port):
        probe = uuid4()
        assert supervisor.ports.reserve(probe, port) == port
        supervisor.ports.release(probe)


async def test_one_instance_does_not_block_the_other(
    supervisor: InstanceSupervisor,
) -> None:
    """验证单个实例启动失败不影响其他实例正常运行。Args: supervisor。"""
    good = _spec(supervisor_port(supervisor, 0), "a")
    await supervisor.start(good)
    doomed = _spec(supervisor_port(supervisor, 1), "b")
    with _occupied(doomed.port), pytest.raises(InstanceStartFailed):
        await supervisor.start(doomed)
    assert await supervisor.get(good.instance_id).is_listening()


async def test_concurrent_starts_of_one_instance_share_one_server(
    supervisor: InstanceSupervisor,
) -> None:
    """验证并发启动同一实例会共享同一个运行对象与端口。Args: supervisor。"""
    spec = _spec(supervisor_port(supervisor, 0))
    first, second = await asyncio.gather(
        supervisor.start(spec), supervisor.start(spec)
    )
    assert first is second
    assert supervisor.ports.reserve(spec.instance_id, spec.port) == spec.port
    with pytest.raises(PortPoolExhausted):
        supervisor.ports.reserve(uuid4(), spec.port)


async def test_concurrent_starts_cannot_overrun_the_limit(
    supervisor: InstanceSupervisor,
) -> None:
    """验证并发启动不会突破实例数量上限。Args: supervisor。"""
    await supervisor.start(_spec(supervisor_port(supervisor, 0), "a"))
    results = await asyncio.gather(
        supervisor.start(_spec(supervisor_port(supervisor, 1), "b")),
        supervisor.start(_spec(supervisor_port(supervisor, 2), "c")),
        return_exceptions=True,
    )
    assert sum(isinstance(item, InstanceLimitReached) for item in results) == 1
    assert supervisor.count() == 2


async def test_launch_says_whether_it_built_a_new_server(
    supervisor: InstanceSupervisor,
) -> None:
    """验证启动结果准确标识是否新创建了实例。Args: supervisor。"""
    spec = _spec(supervisor_port(supervisor, 0))
    _, is_created = await supervisor.launch(spec)
    _, is_created_again = await supervisor.launch(spec)
    assert (is_created, is_created_again) == (True, False)


async def test_restart_rebuilds_the_server_with_the_new_spec(
    supervisor: InstanceSupervisor,
) -> None:
    """验证重启会使用给定规格重建运行实例。Args: supervisor。"""
    spec = _spec(supervisor_port(supervisor, 0))
    first = await supervisor.start(spec)
    second = await supervisor.restart(spec)
    assert second is not first
    assert supervisor.find(spec.instance_id) is second


async def test_cancelled_start_releases_port_and_allows_reuse(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证启动被取消后归还端口且允许立即复用。Args: tmp_path, monkeypatch。"""
    supervisor = InstanceSupervisor(
        ports=PortAllocator(_free_ports(2)),
        pki=PkiStore(tmp_path, valid_days=30),
        max_instances=2,
        on_value_change=lambda _instance_id, _identifier, _value: None,
    )
    cancelled_once = False
    original_watch = ValueWatcher.watch

    async def _cancel_first(
        self: ValueWatcher, server: Server, handles: dict[str, object]
    ) -> None:
        """首次模拟取消异常，后续走原监听逻辑。Args: server, handles。"""
        nonlocal cancelled_once
        if not cancelled_once:
            cancelled_once = True
            raise asyncio.CancelledError
        await original_watch(self, server, handles)

    monkeypatch.setattr(ValueWatcher, "watch", _cancel_first)
    port = supervisor_port(supervisor, 0)
    spec = _spec(port, "cancelled")
    try:
        with pytest.raises(asyncio.CancelledError):
            await supervisor.start(spec)
        assert supervisor.find(spec.instance_id) is None
        reused = await supervisor.start(_spec(port, "reused"))
        assert await reused.is_listening()
    finally:
        await supervisor.stop_all()

"""验证运行中增删节点与热改可写位对真实客户端会话的热生效契约。"""

import asyncio
import contextlib
import socket
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from uuid import uuid4

import pytest
from asyncua import Client, Server

from opcua_server.apps.instance.errors import (
    InstanceNotRunning,
    NodeDeleteFailed,
    NodeIdentifierTaken,
    NodeNotFound,
    NodeNotWritable,
    NodeValueRejected,
)
from opcua_server.apps.instance.runtime.addressspace import (
    CUSTOM_NAMESPACE_INDEX,
    BuiltNode,
    NodeDefinition,
    delete_node,
)
from opcua_server.apps.instance.runtime.instance import (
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


PRESSURE = NodeDefinition(  # 运行期热增压力测试节点
    identifier="plant.pressure",
    browse_name="Pressure",
    data_type="int32",
    initial_value=101,
)


def _node_id(identifier: str) -> str:
    """构造自定义命名空间下的完整节点标识。

    Args: identifier。
    """
    return f"ns={CUSTOM_NAMESPACE_INDEX};s={identifier}"


async def test_added_node_is_readable_by_a_real_client_without_restart(
    instance: RunningInstance,
) -> None:
    """验证热增节点无需重启即可被真实客户端读取。

    Args: instance。
    """
    async with Client(url=instance.spec.endpoint_url()) as client:
        await instance.add_node(PRESSURE)
        node = client.get_node(_node_id(PRESSURE.identifier))
        assert await node.read_value() == 101


async def test_added_node_shows_up_in_browse_without_restart(
    instance: RunningInstance,
) -> None:
    """验证热增节点无需重启即可在浏览结果中出现。

    Args: instance。
    """
    async with Client(url=instance.spec.endpoint_url()) as client:
        await instance.add_node(PRESSURE)
        children = await client.nodes.objects.get_children()
        names = [str(await child.read_browse_name()) for child in children]
        assert any(PRESSURE.browse_name in name for name in names)


async def test_removed_node_is_gone_for_a_real_client_without_restart(
    instance: RunningInstance,
) -> None:
    """验证热删节点后同一客户端会话立即无法读取。

    Args: instance。
    """
    async with Client(url=instance.spec.endpoint_url()) as client:
        node = client.get_node(_node_id(TEMPERATURE.identifier))
        assert await node.read_value() == pytest.approx(20.5)
        await instance.remove_node(TEMPERATURE.identifier)
        with pytest.raises(Exception, match="BadNodeIdUnknown"):
            await node.read_value()


async def test_the_same_session_survives_a_structural_change(
    instance: RunningInstance,
) -> None:
    """验证运行期增删节点不中断已有客户端会话。

    Args: instance。
    """
    async with Client(url=instance.spec.endpoint_url()) as client:
        assert await _eventually(lambda: instance.registry.count() == 1)
        before = instance.sessions()[0].session_id
        await instance.add_node(PRESSURE)
        await instance.remove_node(PRESSURE.identifier)
        assert instance.sessions()[0].session_id == before
        node = client.get_node(_node_id(NAMEPLATE.identifier))
        assert await node.read_value() == "P-01"


async def test_added_node_is_tracked_in_the_identifier_list(
    instance: RunningInstance,
) -> None:
    """验证热增节点会出现在实例节点标识列表中。

    Args: instance。
    """
    await instance.add_node(PRESSURE)
    assert PRESSURE.identifier in instance.node_identifiers()


async def test_removed_node_leaves_no_trace_in_the_map(
    instance: RunningInstance,
) -> None:
    """验证热删节点会从标识列表移除且不可再读取。

    Args: instance。
    """
    await instance.remove_node(TEMPERATURE.identifier)
    assert TEMPERATURE.identifier not in instance.node_identifiers()
    with pytest.raises(NodeNotFound):
        await instance.read_value(TEMPERATURE.identifier)


async def test_added_node_accepts_writes_through_the_management_face(
    instance: RunningInstance,
) -> None:
    """验证热增节点支持通过管理面写入并回读。

    Args: instance。
    """
    await instance.add_node(PRESSURE)
    assert await instance.write_value(PRESSURE.identifier, 7) == 7
    assert await instance.read_value(PRESSURE.identifier) == 7


async def test_adding_a_duplicate_identifier_is_rejected(
    instance: RunningInstance,
) -> None:
    """验证热增重复节点标识时抛出冲突错误。

    Args: instance。
    """
    twin = NodeDefinition(
        identifier=TEMPERATURE.identifier,
        browse_name="Other",
        data_type="int32",
    )
    with pytest.raises(NodeIdentifierTaken):
        await instance.add_node(twin)


async def test_a_rejected_duplicate_leaves_the_original_intact(
    instance: RunningInstance,
) -> None:
    """验证重复热增被拒后原节点值保持不变。

    Args: instance。
    """
    twin = NodeDefinition(
        identifier=TEMPERATURE.identifier,
        browse_name="Other",
        data_type="int32",
    )
    with contextlib.suppress(NodeIdentifierTaken):
        await instance.add_node(twin)
    assert await instance.read_value(TEMPERATURE.identifier) == pytest.approx(
        20.5
    )


async def test_adding_a_node_with_an_out_of_range_initial_value_is_rejected(
    instance: RunningInstance,
) -> None:
    """验证初值越界的热增节点被拒绝且不进入标识列表。

    Args: instance。
    """
    overflow = NodeDefinition(
        identifier="plant.overflow",
        browse_name="Overflow",
        data_type="int32",
        initial_value=2**31,
    )
    with pytest.raises(NodeValueRejected):
        await instance.add_node(overflow)
    assert "plant.overflow" not in instance.node_identifiers()


async def test_removing_an_unknown_node_is_rejected(
    instance: RunningInstance,
) -> None:
    """验证热删未知节点时抛出未找到错误。

    Args: instance。
    """
    with pytest.raises(NodeNotFound):
        await instance.remove_node("nope")


async def test_adding_a_node_to_a_stopped_instance_is_rejected(
    pki: PkiStore,
) -> None:
    """验证向未运行实例热增节点被拒绝。

    Args: pki。
    """
    running = RunningInstance(_spec(_free_port(), nodes=()), pki=pki)
    with pytest.raises(InstanceNotRunning):
        await running.add_node(PRESSURE)


async def test_removing_a_node_from_a_stopped_instance_is_rejected(
    pki: PkiStore,
) -> None:
    """验证从未运行实例热删节点被拒绝。

    Args: pki。
    """
    running = RunningInstance(
        _spec(_free_port(), nodes=(TEMPERATURE,)), pki=pki
    )
    with pytest.raises(InstanceNotRunning):
        await running.remove_node(TEMPERATURE.identifier)


async def test_a_node_added_at_runtime_does_not_survive_a_restart(
    pki: PkiStore,
) -> None:
    """验证运行期热增节点不会在重启后保留。

    Args: pki。
    """
    spec = _spec(_free_port(), nodes=(TEMPERATURE,))
    running = RunningInstance(spec, pki=pki)
    await running.start()
    await running.add_node(PRESSURE)
    await running.stop()
    await running.start()
    try:
        assert running.node_identifiers() == [TEMPERATURE.identifier]
    finally:
        await running.stop()


async def test_concurrent_adds_are_serialised(
    instance: RunningInstance,
) -> None:
    """验证并发热增节点不会互相覆盖。

    Args: instance。
    """
    definitions = [
        NodeDefinition(
            identifier=f"plant.bulk{index}",
            browse_name=f"Bulk{index}",
            data_type="int32",
            initial_value=index,
        )
        for index in range(8)
    ]
    await asyncio.gather(
        *(instance.add_node(definition) for definition in definitions)
    )
    added = set(instance.node_identifiers())
    assert {definition.identifier for definition in definitions} <= added


async def test_concurrent_add_and_remove_leave_a_consistent_map(
    instance: RunningInstance,
) -> None:
    """验证并发热增与热删后节点标识集合保持一致。

    Args: instance。
    """
    await instance.add_node(PRESSURE)
    await asyncio.gather(
        instance.remove_node(PRESSURE.identifier),
        instance.add_node(
            NodeDefinition(
                identifier="plant.extra",
                browse_name="Extra",
                data_type="int32",
            )
        ),
    )
    assert PRESSURE.identifier not in instance.node_identifiers()
    assert "plant.extra" in instance.node_identifiers()


async def test_a_failed_delete_puts_the_node_back_in_the_map(
    instance: RunningInstance, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证删除节点失败时保留原有节点映射与值。

    Args: instance, monkeypatch。
    """

    async def _refuse(_server: object, _node: object) -> None:
        """模拟地址空间拒绝删除节点。

        Args: _server, _node。
        """
        raise NodeDeleteFailed("模拟地址空间拒绝删除")

    monkeypatch.setattr(
        "opcua_server.apps.instance.runtime.instance.delete_node", _refuse
    )
    with pytest.raises(NodeDeleteFailed):
        await instance.remove_node(TEMPERATURE.identifier)
    assert TEMPERATURE.identifier in instance.node_identifiers()
    assert await instance.read_value(TEMPERATURE.identifier) == pytest.approx(
        20.5
    )


async def test_a_vanished_node_surfaces_as_a_domain_error_on_write(
    instance: RunningInstance,
) -> None:
    """验证节点在写入期间消失时抛出领域未找到异常。

    Args: instance。
    """
    node = instance._nodes[TEMPERATURE.identifier]
    await delete_node(instance._require_running(), node)
    with pytest.raises(NodeNotFound):
        await instance.write_value(TEMPERATURE.identifier, 1.0)


async def test_a_vanished_node_surfaces_as_a_domain_error_on_read(
    instance: RunningInstance,
) -> None:
    """验证节点在读取期间消失时抛出领域未找到异常。

    Args: instance。
    """
    node = instance._nodes[TEMPERATURE.identifier]
    await delete_node(instance._require_running(), node)
    with pytest.raises(NodeNotFound):
        await instance.read_value(TEMPERATURE.identifier)


async def test_set_writable_off_is_enforced_for_the_management_write(
    instance: RunningInstance,
) -> None:
    """验证热改为只读后管理面写入被拒绝。

    Args: instance。
    """
    await instance.set_node_writable(TEMPERATURE.identifier, is_writable=False)
    with pytest.raises(NodeNotWritable):
        await instance.write_value(TEMPERATURE.identifier, 30.0)


async def test_set_writable_on_an_object_node_is_a_no_op(
    instance: RunningInstance,
) -> None:
    """验证对对象节点热改可写位为空操作。

    Args: instance。
    """
    machine = NodeDefinition(
        identifier="plant.machine",
        browse_name="Machine",
        node_class="object",
    )
    await instance.add_node(machine)
    before = instance._nodes[machine.identifier]
    await instance.set_node_writable(machine.identifier, is_writable=False)
    assert instance._nodes[machine.identifier] is before


async def test_set_writable_on_frees_a_previously_read_only_node(
    instance: RunningInstance,
) -> None:
    """验证将只读节点热改为可写后允许管理面写入。

    Args: instance。
    """
    await instance.set_node_writable(NAMEPLATE.identifier, is_writable=True)
    assert await instance.write_value(NAMEPLATE.identifier, "P-02") == "P-02"


async def test_set_writable_on_an_unknown_identifier_is_rejected(
    instance: RunningInstance,
) -> None:
    """验证热改未知节点可写位时抛出未找到错误。

    Args: instance。
    """
    with pytest.raises(NodeNotFound):
        await instance.set_node_writable("nope", is_writable=True)


async def test_set_writable_on_a_stopped_instance_is_rejected(
    pki: PkiStore,
) -> None:
    """验证对未运行实例热改节点可写位被拒绝。

    Args: pki。
    """
    running = RunningInstance(
        _spec(_free_port(), nodes=(TEMPERATURE,)), pki=pki
    )
    with pytest.raises(InstanceNotRunning):
        await running.set_node_writable(
            TEMPERATURE.identifier, is_writable=False
        )


async def test_a_parent_delete_failure_keeps_already_deleted_children_out(
    instance: RunningInstance, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证父节点删除失败时已删子节点不回填至映射。

    Args: instance, monkeypatch。
    """
    folder = NodeDefinition(
        identifier="plant.folder", browse_name="Folder", node_class="object"
    )
    child = NodeDefinition(
        identifier="plant.folder.child",
        browse_name="Child",
        data_type="double",
        initial_value=1.0,
        parent_identifier=folder.identifier,
    )
    await instance.add_node(folder)
    await instance.add_node(child)

    async def _refuse_parent(server: Server, node: BuiltNode) -> None:
        """放行子节点删除并模拟父节点删除失败。

        Args: server, node。
        """
        if node.definition.identifier == folder.identifier:
            raise NodeDeleteFailed("模拟父节点删除失败")
        await delete_node(server, node)

    monkeypatch.setattr(
        "opcua_server.apps.instance.runtime.instance.delete_node",
        _refuse_parent,
    )
    with pytest.raises(NodeDeleteFailed):
        await instance.remove_node(folder.identifier)
    assert child.identifier not in instance.node_identifiers()
    assert folder.identifier in instance.node_identifiers()

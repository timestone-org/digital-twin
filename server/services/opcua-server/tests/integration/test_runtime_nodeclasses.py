"""验证节点类别、父子层级树构建与 BrowsePath 寻址契约。"""

import socket
from collections.abc import AsyncIterator
from pathlib import Path
from uuid import uuid4

import pytest
from asyncua import Client, ua

from opcua_server.apps.instance.errors import (
    InstanceStartFailed,
    NodeNotFound,
)
from opcua_server.apps.instance.runtime.addressspace import (
    CUSTOM_NAMESPACE_INDEX,
    NodeDefinition,
    order_by_depth,
)
from opcua_server.apps.instance.runtime.instance import (
    LOOPBACK,
    InstanceSpec,
    RunningInstance,
    SecurityProfile,
)
from opcua_server.apps.instance.runtime.pki import PkiStore

OPEN_PROFILE = SecurityProfile(  # 开放匿名测试安全配置
    allow_anonymous=True, allow_insecure_transport=True
)

PLANT = NodeDefinition(  # 根节点工厂对象
    identifier="plant",
    browse_name="Plant",
    node_class="object",
)
LINE = NodeDefinition(  # 子级产线对象
    identifier="plant.line1",
    browse_name="Line1",
    node_class="object",
    parent_identifier="plant",
)
TEMPERATURE = NodeDefinition(  # 产线温度变量节点
    identifier="plant.line1.temperature",
    browse_name="Temperature",
    data_type="double",
    initial_value=20.5,
    parent_identifier="plant.line1",
)
SERIAL = NodeDefinition(  # 工厂序列号属性节点
    identifier="plant.serial",
    browse_name="Serial",
    node_class="property",
    data_type="string",
    initial_value="P-01",
    parent_identifier="plant",
)

TREE = (PLANT, LINE, TEMPERATURE, SERIAL)  # 测试层级节点树


def _free_port() -> int:
    """获取当前可用的回环监听端口。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind((LOOPBACK, 0))
        return int(probe.getsockname()[1])


def _node_id(identifier: str) -> str:
    """构造自定义命名空间下的完整节点标识。

    Args: identifier。
    """
    return f"ns={CUSTOM_NAMESPACE_INDEX};s={identifier}"


def _spec(port: int, *, nodes: tuple[NodeDefinition, ...]) -> InstanceSpec:
    """构造测试运行实例规格。

    Args: port, nodes。
    """
    return InstanceSpec(
        instance_id=uuid4(),
        name="plant-tree",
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
    """启动包含完整层级节点树的测试实例并在结束后停止。

    Args: pki。
    """
    running = RunningInstance(_spec(_free_port(), nodes=TREE), pki=pki)
    await running.start()
    try:
        yield running
    finally:
        await running.stop()


@pytest.fixture
async def client(instance: RunningInstance) -> AsyncIterator[Client]:
    """提供连接到测试实例的真实客户端会话。

    Args: instance。
    """
    async with Client(url=instance.spec.endpoint_url()) as connected:
        yield connected


async def test_object_node_is_really_an_object_for_the_client(
    client: Client,
) -> None:
    """验证对象节点在客户端侧的节点类别为 Object。

    Args: client。
    """
    node_class = await client.get_node(_node_id("plant")).read_node_class()
    assert node_class == ua.NodeClass.Object


async def test_property_node_is_really_a_property_for_the_client(
    client: Client,
) -> None:
    """验证属性节点在客户端侧的节点类别为 Variable。

    Args: client。
    """
    node_class = await client.get_node(
        _node_id("plant.serial")
    ).read_node_class()
    assert node_class == ua.NodeClass.Variable


async def test_variable_under_a_nested_object_is_readable(
    client: Client,
) -> None:
    """验证嵌套对象下的变量节点可被客户端读取。

    Args: client。
    """
    value = await client.get_node(
        _node_id("plant.line1.temperature")
    ).read_value()
    assert value == pytest.approx(20.5)


async def test_the_tree_is_reachable_by_browse_path(client: Client) -> None:
    """验证节点树可通过 BrowsePath 逐层寻址到目标节点。

    Args: client。
    """
    objects = client.get_objects_node()
    found = await objects.get_child(
        [
            f"{CUSTOM_NAMESPACE_INDEX}:Plant",
            f"{CUSTOM_NAMESPACE_INDEX}:Line1",
            f"{CUSTOM_NAMESPACE_INDEX}:Temperature",
        ]
    )
    assert found.nodeid.to_string() == _node_id("plant.line1.temperature")


async def test_child_hot_added_under_an_object_is_readable_at_once(
    instance: RunningInstance, client: Client
) -> None:
    """验证在已有会话上向对象热增子节点后可立即读取且会话不断开。

    Args: instance, client。
    """
    before = instance.sessions()[0].session_id
    await instance.add_node(
        NodeDefinition(
            identifier="plant.line1.pressure",
            browse_name="Pressure",
            data_type="int32",
            initial_value=101,
            parent_identifier="plant.line1",
        )
    )
    value = await client.get_node(_node_id("plant.line1.pressure")).read_value()
    assert value == 101
    assert instance.sessions()[0].session_id == before


async def test_removing_an_object_takes_its_subtree_with_it(
    instance: RunningInstance, client: Client
) -> None:
    """验证删除父对象节点时会级联删除其子树节点。

    Args: instance, client。
    """
    await instance.remove_node("plant.line1")
    with pytest.raises(ua.UaStatusCodeError):
        await client.get_node(_node_id("plant.line1.temperature")).read_value()
    assert "plant.line1" not in instance.node_identifiers()
    assert "plant.line1.temperature" not in instance.node_identifiers()


async def test_removing_an_object_keeps_its_siblings(
    instance: RunningInstance, client: Client
) -> None:
    """验证删除对象节点不会影响同级节点。

    Args: instance, client。
    """
    await instance.remove_node("plant.line1")
    value = await client.get_node(_node_id("plant.serial")).read_value()
    assert value == "P-01"


async def test_hot_add_with_an_unknown_parent_is_rejected(
    instance: RunningInstance,
) -> None:
    """验证热增节点引用不存在父节点时被拒绝。

    Args: instance。
    """
    orphan = NodeDefinition(
        identifier="plant.orphan",
        browse_name="Orphan",
        data_type="int32",
        parent_identifier="plant.nonexistent",
    )
    with pytest.raises(NodeNotFound, match="父节点"):
        await instance.add_node(orphan)
    assert "plant.orphan" not in instance.node_identifiers()


async def test_building_a_tree_with_a_missing_parent_fails_loudly(
    pki: PkiStore,
) -> None:
    """验证启动包含缺失父节点的节点树时抛出未找到错误。

    Args: pki。
    """
    lonely = NodeDefinition(
        identifier="a",
        browse_name="A",
        data_type="int32",
        parent_identifier="missing",
    )
    running = RunningInstance(_spec(_free_port(), nodes=(lonely,)), pki=pki)
    with pytest.raises(NodeNotFound, match="父节点"):
        await running.start()


def test_order_by_depth_puts_parents_first() -> None:
    """验证按深度排序保证父节点位于子节点之前。"""
    ordered = order_by_depth([TEMPERATURE, SERIAL, LINE, PLANT])
    placed = [definition.identifier for definition in ordered]
    assert placed.index("plant") < placed.index("plant.line1")
    assert placed.index("plant.line1") < placed.index("plant.line1.temperature")


def test_a_parent_cycle_fails_loudly() -> None:
    """验证父子关系成环时排序抛出启动失败错误。"""
    left = NodeDefinition(
        identifier="left", browse_name="L", parent_identifier="right"
    )
    right = NodeDefinition(
        identifier="right", browse_name="R", parent_identifier="left"
    )
    with pytest.raises(InstanceStartFailed, match="成环"):
        order_by_depth([left, right])

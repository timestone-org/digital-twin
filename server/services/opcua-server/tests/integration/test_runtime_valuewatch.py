"""验证管理面写值、真实客户端写值与节点热变更的值监听契约。"""

import asyncio
import json
import math
import socket
import uuid
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from uuid import uuid4

import pytest
from asyncua import Client, ua

from lib.logging import (
    bind_log_context,
    current_log_context,
    new_span_id,
    new_trace_id,
    reset_log_context,
)
from opcua_server.apps.instance.errors import NodeDeleteFailed
from opcua_server.apps.instance.runtime.addressspace import (
    CUSTOM_NAMESPACE_INDEX,
    NodeDefinition,
)
from opcua_server.apps.instance.runtime.instance import (
    LOOPBACK,
    InstanceSpec,
    RunningInstance,
    SecurityProfile,
)
from opcua_server.apps.instance.runtime.pki import PkiStore

CONDITION_TIMEOUT_S = 5.0  # 异步条件等待超时秒数
CONDITION_POLL_S = 0.02  # 异步条件轮询间隔秒数

OPEN_PROFILE = SecurityProfile(  # 允许匿名与明文传输的测试安全配置
    allow_anonymous=True, allow_insecure_transport=True
)
TEMPERATURE = NodeDefinition(  # 温度测试变量节点定义
    identifier="plant.temperature",
    browse_name="Temperature",
    data_type="double",
    initial_value=20.5,
)

Seen = list[tuple[uuid.UUID, str, object]]


def _free_port() -> int:
    """申请一个当前空闲的本地 TCP 端口。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind((LOOPBACK, 0))
        return int(probe.getsockname()[1])


async def _eventually(predicate: Callable[[], bool]) -> bool:
    """在超时窗口内轮询等待谓词成立。Args: predicate。"""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + CONDITION_TIMEOUT_S
    while loop.time() < deadline:
        if predicate():
            return True
        await asyncio.sleep(CONDITION_POLL_S)
    return predicate()


@pytest.fixture
def pki(tmp_path: Path) -> PkiStore:
    """提供临时目录中的证书存储。Args: tmp_path。"""
    return PkiStore(tmp_path, valid_days=30)


@pytest.fixture
async def watched(
    pki: PkiStore,
) -> AsyncIterator[tuple[RunningInstance, Seen]]:
    """提供已启用值监听的运行实例并在结束后停止。Args: pki。"""
    seen: Seen = []

    async def on_change(
        instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
        """记录收到的节点值变更事件。Args: instance_id, identifier, value。"""
        seen.append((instance_id, identifier, value))

    running = RunningInstance(
        InstanceSpec(
            instance_id=uuid4(),
            name="plant-watch",
            port=_free_port(),
            namespace_uri="urn:digitaltwin:test",
            host=LOOPBACK,
            nodes=(TEMPERATURE,),
            security=OPEN_PROFILE,
        ),
        pki=pki,
        on_value_change=on_change,
    )
    await running.start()
    try:
        yield running, seen
    finally:
        await running.stop()


async def test_a_management_write_is_seen(
    watched: tuple[RunningInstance, Seen],
) -> None:
    """验证管理面写值会被值监听回调收到。Args: watched。"""
    running, seen = watched
    await running.write_value(TEMPERATURE.identifier, 42.5)
    assert await _eventually(lambda: any(item[2] == 42.5 for item in seen))
    assert seen[-1][0] == running.spec.instance_id
    assert seen[-1][1] == TEMPERATURE.identifier


async def test_a_write_from_a_real_client_is_seen(
    watched: tuple[RunningInstance, Seen],
) -> None:
    """验证真实 OPC UA 客户端写值会被值监听回调收到。Args: watched。"""
    running, seen = watched
    seen.clear()
    async with Client(url=running.spec.endpoint_url()) as client:
        node = client.get_node(
            f"ns={CUSTOM_NAMESPACE_INDEX};s={TEMPERATURE.identifier}"
        )
        await node.write_value(77.25)
    assert await _eventually(lambda: any(item[2] == 77.25 for item in seen))
    assert seen[-1][1] == TEMPERATURE.identifier


async def test_a_hot_added_node_is_watched_too(
    watched: tuple[RunningInstance, Seen],
) -> None:
    """验证运行期热添加节点也会触发值监听回调。Args: watched。"""
    running, seen = watched
    added = NodeDefinition(
        identifier="plant.pressure",
        browse_name="Pressure",
        data_type="double",
        initial_value=1.0,
    )
    await running.add_node(added)
    seen.clear()
    await running.write_value(added.identifier, 3.25)
    assert await _eventually(lambda: any(item[2] == 3.25 for item in seen))
    assert seen[-1][1] == added.identifier


async def test_a_change_does_not_inherit_the_trace_of_the_start_request(
    pki: PkiStore,
) -> None:
    """验证值变更通知使用独立追踪上下文而非启动请求链路。Args: pki。"""
    start_trace, start_span = new_trace_id(), new_span_id()
    traces: list[str | None] = []
    spans: list[str | None] = []

    async def on_change(
        _instance_id: uuid.UUID, _identifier: str, _value: object
    ) -> None:
        """收集回调链路标识。Args: _instance_id, _identifier, _value。"""
        traces.append(current_log_context().trace_id)
        spans.append(current_log_context().span_id)

    running = RunningInstance(
        InstanceSpec(
            instance_id=uuid4(),
            name="plant-trace",
            port=_free_port(),
            namespace_uri="urn:digitaltwin:test",
            host=LOOPBACK,
            nodes=(TEMPERATURE,),
            security=OPEN_PROFILE,
        ),
        pki=pki,
        on_value_change=on_change,
    )
    token = bind_log_context(trace_id=start_trace, span_id=start_span)
    try:
        await running.start()
    finally:
        reset_log_context(token)
    try:
        await running.write_value(TEMPERATURE.identifier, 12.5)
        assert await _eventually(lambda: len(traces) >= 2)
    finally:
        await running.stop()
    assert start_trace not in traces
    assert all(trace is not None for trace in traces)
    assert start_span not in spans


PLANT = NodeDefinition(  # 工厂对象测试节点定义
    identifier="plant", browse_name="Plant", node_class="object"
)
LINE = NodeDefinition(  # 产线对象测试节点定义
    identifier="plant.line1",
    browse_name="Line1",
    node_class="object",
    parent_identifier=PLANT.identifier,
)
CHILD_TEMP = NodeDefinition(  # 产线温度变量测试节点定义
    identifier="plant.line1.temperature",
    browse_name="Temperature",
    data_type="double",
    initial_value=20.5,
    parent_identifier=LINE.identifier,
)
CHILD_SERIAL = NodeDefinition(  # 工厂序列号属性测试节点定义
    identifier="plant.serial",
    browse_name="Serial",
    node_class="property",
    data_type="string",
    initial_value="P-01",
    parent_identifier=PLANT.identifier,
)
SIBLING_FLOW = NodeDefinition(  # 独立流量变量测试节点定义
    identifier="outside.flow",
    browse_name="Flow",
    data_type="double",
    initial_value=5.0,
)


def _make_watched(
    pki: PkiStore, name: str, nodes: tuple[NodeDefinition, ...]
) -> tuple[RunningInstance, Seen]:
    """构造未启动的带值监听运行实例及其事件列表。Args: pki, name, nodes。"""
    seen: Seen = []

    async def on_change(
        instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
        """记录收到的节点值变更事件。Args: instance_id, identifier, value。"""
        seen.append((instance_id, identifier, value))

    running = RunningInstance(
        InstanceSpec(
            instance_id=uuid4(),
            name=name,
            port=_free_port(),
            namespace_uri="urn:digitaltwin:test",
            host=LOOPBACK,
            nodes=nodes,
            security=OPEN_PROFILE,
        ),
        pki=pki,
        on_value_change=on_change,
    )
    return running, seen


async def test_hot_added_variable_after_empty_start_is_watched(
    pki: PkiStore,
) -> None:
    """验证空地址空间启动后热添加的变量节点可正常监听写值。Args: pki。"""
    running, seen = _make_watched(pki, "empty-start", ())
    await running.start()
    try:
        added = NodeDefinition(
            identifier="plant.pressure",
            browse_name="Pressure",
            data_type="double",
            initial_value=1.0,
        )
        await running.add_node(added)
        seen.clear()
        await running.write_value(added.identifier, 3.25)
        assert await _eventually(
            lambda: any(
                item[1] == added.identifier and item[2] == 3.25 for item in seen
            )
        )
        seen.clear()
        async with Client(url=running.spec.endpoint_url()) as client:
            node = client.get_node(
                f"ns={CUSTOM_NAMESPACE_INDEX};s={added.identifier}"
            )
            await node.write_value(8.75)
        assert await _eventually(
            lambda: any(
                item[1] == added.identifier and item[2] == 8.75 for item in seen
            )
        )
    finally:
        await running.stop()


async def test_object_nodes_are_not_subscribed_on_start_or_hot_add(
    pki: PkiStore,
) -> None:
    """验证对象节点在启动与热添加时均不会被订阅监听。Args: pki。"""
    running, seen = _make_watched(pki, "object-only-start", (PLANT,))
    await running.start()
    try:
        watcher = running._watcher
        assert watcher is not None
        subscription = watcher._subscription
        assert subscription is not None
        assert watcher._identifiers == {}
        assert subscription._monitored_items == {}

        await running.add_node(LINE)
        assert watcher._identifiers == {}
        assert subscription._monitored_items == {}

        await running.add_node(CHILD_SERIAL)
        assert set(watcher._identifiers.values()) == {CHILD_SERIAL.identifier}
        assert len(subscription._monitored_items) == 1

        seen.clear()
        await running.write_value(CHILD_SERIAL.identifier, "P-02")
        assert await _eventually(
            lambda: any(
                item[1] == CHILD_SERIAL.identifier and item[2] == "P-02"
                for item in seen
            )
        )
    finally:
        await running.stop()


async def test_removing_a_subtree_unsubscribes_all_descendant_valued_nodes(
    pki: PkiStore,
) -> None:
    """验证删除子树会取消其下所有值节点的监听且支持重建监听。Args: pki。"""
    nodes = (PLANT, LINE, CHILD_TEMP, CHILD_SERIAL, SIBLING_FLOW)
    running, seen = _make_watched(pki, "subtree-unwatch", nodes)
    await running.start()
    try:
        watcher = running._watcher
        assert watcher is not None
        subscription = watcher._subscription
        assert subscription is not None
        assert running._server is not None
        internal_sub = (
            running._server.iserver.subscription_service.subscriptions[
                subscription.subscription_id
            ]
        )
        assert len(subscription._monitored_items) == 3
        assert len(internal_sub.monitored_item_srv._monitored_items) == 3

        await running.remove_node(PLANT.identifier)

        assert set(watcher._identifiers.values()) == {SIBLING_FLOW.identifier}
        assert len(subscription._monitored_items) == 1
        assert len(internal_sub.monitored_item_srv._monitored_items) == 1
        assert len(internal_sub.monitored_item_srv._monitored_datachange) == 1

        seen.clear()
        await running.write_value(SIBLING_FLOW.identifier, 9.5)
        assert await _eventually(
            lambda: any(
                item[1] == SIBLING_FLOW.identifier and item[2] == 9.5
                for item in seen
            )
        )

        recreated = NodeDefinition(
            identifier=CHILD_TEMP.identifier,
            browse_name="Temperature",
            data_type="double",
            initial_value=10.0,
        )
        await running.add_node(recreated)
        seen.clear()
        await running.write_value(recreated.identifier, 33.5)
        assert await _eventually(
            lambda: any(
                item[1] == recreated.identifier and item[2] == 33.5
                for item in seen
            )
        )
    finally:
        await running.stop()


async def test_failed_delete_keeps_existing_node_watched(
    watched: tuple[RunningInstance, Seen], monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证节点删除失败后原有监听仍保持有效。Args: watched, monkeypatch。"""
    running, seen = watched

    async def _refuse(_server: object, _node: object) -> None:
        """模拟地址空间拒绝删除节点。Args: _server, _node。"""
        raise NodeDeleteFailed("模拟地址空间拒绝删除")

    monkeypatch.setattr(
        "opcua_server.apps.instance.runtime.instance.delete_node", _refuse
    )
    with pytest.raises(NodeDeleteFailed):
        await running.remove_node(TEMPERATURE.identifier)

    seen.clear()
    await running.write_value(TEMPERATURE.identifier, 66.5)
    assert await _eventually(
        lambda: any(
            item[1] == TEMPERATURE.identifier and item[2] == 66.5
            for item in seen
        )
    )


async def test_nonfinite_internal_write_is_dropped_from_value_notifications(
    watched: tuple[RunningInstance, Seen],
) -> None:
    """验证非有限浮点值写入会被值监听回调过滤。Args: watched。"""
    running, seen = watched
    assert running._server is not None
    seen.clear()
    node = running._server.get_node(
        f"ns={CUSTOM_NAMESPACE_INDEX};s={TEMPERATURE.identifier}"
    )
    await node.write_value(ua.Variant(float("nan"), ua.VariantType.Double))
    await asyncio.sleep(0.2)
    await running.write_value(TEMPERATURE.identifier, 55.5)
    assert await _eventually(
        lambda: any(
            item[1] == TEMPERATURE.identifier and item[2] == 55.5
            for item in seen
        )
    )
    assert all(
        not isinstance(item[2], float) or math.isfinite(item[2])
        for item in seen
    )
    json.dumps([item[2] for item in seen], allow_nan=False)

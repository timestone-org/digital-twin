"""值变化监听：两条写入路径都要被同一个回调看见。

⚠ 这一组的价值在**真实客户端**那一半：上位机经 opc.tcp 写值不经过管理面的
任何代码，只有让一条真的 `asyncua.Client` 会话写进去、再断言回调收到了，
才算证明了「SCADA 写值前端也能看见」。用管理面自己的写值去验只证明了一半。
"""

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

CONDITION_TIMEOUT_S = 5.0
CONDITION_POLL_S = 0.02

OPEN_PROFILE = SecurityProfile(
    allow_anonymous=True, allow_insecure_transport=True
)
TEMPERATURE = NodeDefinition(
    identifier="plant.temperature",
    browse_name="Temperature",
    data_type="double",
    initial_value=20.5,
)

Seen = list[tuple[uuid.UUID, str, object]]


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind((LOOPBACK, 0))
        return int(probe.getsockname()[1])


async def _eventually(predicate: Callable[[], bool]) -> bool:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + CONDITION_TIMEOUT_S
    while loop.time() < deadline:
        if predicate():
            return True
        await asyncio.sleep(CONDITION_POLL_S)
    return predicate()


@pytest.fixture
def pki(tmp_path: Path) -> PkiStore:
    return PkiStore(tmp_path, valid_days=30)


@pytest.fixture
async def watched(
    pki: PkiStore,
) -> AsyncIterator[tuple[RunningInstance, Seen]]:
    """一台带值监听的实例，用完必停——否则端口会漏到后续用例。"""
    seen: Seen = []

    async def on_change(
        instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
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
    running, seen = watched
    # ⚠ 订阅建立时 asyncua 会先推一次**当前值**（OPC UA 的标准行为），所以
    # 不能只等「有没有通知」，要等目标值真的到达
    await running.write_value(TEMPERATURE.identifier, 42.5)
    assert await _eventually(lambda: any(item[2] == 42.5 for item in seen))
    assert seen[-1][0] == running.spec.instance_id
    assert seen[-1][1] == TEMPERATURE.identifier


async def test_a_write_from_a_real_client_is_seen(
    watched: tuple[RunningInstance, Seen],
) -> None:
    """⚠ 这条是本组的重点：上位机写值不经过管理面的任何代码。"""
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
    """⚠ 订阅集是在实例启动那一刻定下来的。

    热加的节点不补进去的话，它**永远不会推值**——而热加是文档化的能力，
    表现会是「新加的点在页面上永远不动」，且没有任何报错。
    """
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
    """⚠ 内部订阅的循环是起实例那一刻建的，会抄走那次请求的上下文。

    不另开链路的话，这台实例之后每一次值变化都挂在「启动」那条 trace 上。
    """
    start_trace, start_span = new_trace_id(), new_span_id()
    traces: list[str | None] = []
    spans: list[str | None] = []

    async def on_change(
        _instance_id: uuid.UUID, _identifier: str, _value: object
    ) -> None:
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
    # 新链路配旧 span 会拼出一条指向别家父节点的 traceparent
    assert start_span not in spans


PLANT = NodeDefinition(
    identifier="plant", browse_name="Plant", node_class="object"
)
LINE = NodeDefinition(
    identifier="plant.line1",
    browse_name="Line1",
    node_class="object",
    parent_identifier=PLANT.identifier,
)
CHILD_TEMP = NodeDefinition(
    identifier="plant.line1.temperature",
    browse_name="Temperature",
    data_type="double",
    initial_value=20.5,
    parent_identifier=LINE.identifier,
)
CHILD_SERIAL = NodeDefinition(
    identifier="plant.serial",
    browse_name="Serial",
    node_class="property",
    data_type="string",
    initial_value="P-01",
    parent_identifier=PLANT.identifier,
)
SIBLING_FLOW = NodeDefinition(
    identifier="outside.flow",
    browse_name="Flow",
    data_type="double",
    initial_value=5.0,
)


def _make_watched(
    pki: PkiStore, name: str, nodes: tuple[NodeDefinition, ...]
) -> tuple[RunningInstance, Seen]:
    seen: Seen = []

    async def on_change(
        instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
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

        # 删除后再用原标识热加，应重新建立监听并正常推送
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
    running, seen = watched

    async def _refuse(_server: object, _node: object) -> None:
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

"""在隔离实例训练工作流、发布失标点并经 opc.tcp 读回。"""

import os
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest
from asyncua import Client
from conftest import AppContext, SignHeaders
from integration.ac_model_helpers import PREFIX, TZ, create_model, seed_room
from integration.hvac_workflow_helpers import binding, train_graph
from integration.test_hvac_duration_templates import (
    _configured_graph,
    _running_minutes,
    _trend_history,
)
from unit.opcua_fakes import FakeNodeWriter
from unit.source_fakes import FakeAcSource

from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.opcua import OpcuaClient


@dataclass(frozen=True)
class PredictionPoint:
    """本次验收创建的隔离点位。"""

    instance_id: str
    node_id: str
    endpoint: str
    namespace: str


@asynccontextmanager
async def new_point(admin: httpx.AsyncClient) -> AsyncIterator[PredictionPoint]:
    """在指定测试服务创建一次性实例与浮点节点，退出时释放。Args: admin。"""
    name = f"hvac-loss-{uuid.uuid4().hex[:12]}"
    namespace = f"urn:{name}"
    path = "/api/v1/opcua/instances"
    created = await admin.post(
        path,
        json={
            "name": name,
            "namespace_uri": namespace,
            "security_policies": ["NoSecurity"],
            "is_anonymous_allowed": True,
        },
    )
    created.raise_for_status()
    instance = created.json()["data"]
    resource = f"{path}/{instance['id']}"
    try:
        node = await admin.post(
            f"{resource}/nodes",
            json={
                "identifier": "Room.LossMinutes",
                "browse_name": "Room.LossMinutes",
                "data_type": "double",
                "initial_value": -42.0,
                "access_level": 3,
            },
        )
        node.raise_for_status()
        started = await admin.post(f"{resource}:start")
        started.raise_for_status()
        yield PredictionPoint(
            instance["id"],
            node.json()["data"]["node"]["id"],
            instance["endpoint_url"],
            namespace,
        )
    finally:
        await admin.post(f"{resource}:stop")
        deleted = await admin.delete(resource)
        deleted.raise_for_status()


async def bind_workflow(context: AppContext, source: FakeAcSource) -> str:
    """经平台训练、封存并绑定一个已知为五分钟的失标模型。

    Args: context, source。
    """
    room = await seed_room(context.session)
    model = await create_model(
        context.client, dict(context.client.headers), room
    )
    graph = PipelineGraph.model_validate(
        _configured_graph("hvac_shutdown_loss", room.room_id)
    )
    graph.nodes[0].config["input_mode"] = "trend_5m"
    source.samples = _trend_history()
    version = await train_graph(
        context,
        graph.model_dump(mode="json"),
        AcSourceReader(source=source, timezone=TZ),
    )
    path = f"{PREFIX}/ac-models/{model['id']}"
    saved = await context.client.put(
        f"{path}/workflow-bindings",
        json={"bindings": [binding(None, version, kind="hvac_shutdown_loss")]},
    )
    saved.raise_for_status()
    return path


async def verify_reads(
    context: AppContext, source: FakeAcSource, path: str, point: PredictionPoint
) -> None:
    """连续发布四种工况并从独立上位客户端核对实际数字。

    Args: context, source, path, point。
    """
    saved = await context.client.put(
        f"{path}/publication",
        json={
            "opcua_instance_id": point.instance_id,
            "shutdown_loss_node_id": point.node_id,
        },
    )
    saved.raise_for_status()
    async with Client(point.endpoint) as consumer:
        index = await consumer.get_namespace_index(point.namespace)
        node = consumer.get_node(f"ns={index};s=Room.LossMinutes")
        assert await node.read_value() == -42
        for scenario, expected in (
            ("complete", 5),
            ("gap", -1),
            ("outside", 0),
            ("empty", -1),
        ):
            now = datetime.now(ZoneInfo(TZ)).replace(
                tzinfo=None, second=0, microsecond=0
            )
            source.samples = _running_minutes(now + timedelta(minutes=1))
            if scenario == "gap":
                del source.samples[2]
            elif scenario == "outside":
                source.samples[-1]["workshop_temp_avg"] = 33
            elif scenario == "empty":
                source.samples.clear()
            response = await context.client.post(f"{path}/publication:publish")
            response.raise_for_status()
            (item,) = response.json()["data"]["items"]
            assert item["kind"] == "shutdown_loss"
            assert item["value"] == pytest.approx(expected)
            assert await node.read_value() == pytest.approx(expected)


@pytest.mark.asyncio
async def test_prediction_over_native_opcua(
    app_context: AppContext,
    sign: SignHeaders,
    ac_source: FakeAcSource,
    node_writer: FakeNodeWriter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """平台处理真实 HTTP 契约；客户端读取临时实例的真实地址空间。

    Args: app_context, sign, ac_source, node_writer, monkeypatch。
    """
    base = os.environ["HVAC_TEST_OPCUA_URL"]
    writer = OpcuaClient(
        base_url=base,
        service_key=os.environ["OPCUA_EDGE_SERVICE_KEY"],
        timeout_s=5,
    )
    monkeypatch.setattr(node_writer, "resolve", writer.resolve)
    monkeypatch.setattr(node_writer, "write", writer.write)
    try:
        path = await bind_workflow(app_context, ac_source)
        async with (
            httpx.AsyncClient(
                base_url=base,
                headers=sign(["opcua:manage", "opcua:operate"]),
                timeout=30,
            ) as admin,
            new_point(admin) as point,
        ):
            await verify_reads(app_context, ac_source, path, point)
    finally:
        await writer.close()

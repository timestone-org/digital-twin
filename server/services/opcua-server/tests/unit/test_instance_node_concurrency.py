"""实例生命周期与节点热变更之间的实例级串行锁回归测试（BUG-038/040/043）。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import cast
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from lib.utils.timeutils import utcnow
from opcua_server.apps.instance.errors import InstanceNotFound
from opcua_server.apps.instance.models import Instance, Node
from opcua_server.apps.instance.runtime.instance import InstanceSpec
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.schemas import NodeCreateIn, NodeUpdateIn
from opcua_server.apps.instance.services.instance_service import (
    InstanceService,
)
from opcua_server.apps.instance.services.node_service import NodeService
from opcua_server.apps.instance.services.realtime import RealtimeClient


class _FakeDatabase:
    """为并发编排单测提供无真实库依赖的异步会话上下文。"""

    def __init__(self) -> None:
        self.session_mock = AsyncMock(spec=AsyncSession)

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        yield self.session_mock


class _SharedLockSupervisor:
    """提供与 InstanceSupervisor 同口径的 operation_lock 并记录调用轨迹。"""

    def __init__(self) -> None:
        self._operation_locks: dict[UUID, asyncio.Lock] = {}
        self.events: list[str] = []
        self.stopped: list[UUID] = []
        self.running: dict[UUID, object] = {}

    def operation_lock(self, instance_id: UUID) -> asyncio.Lock:
        return self._operation_locks.setdefault(instance_id, asyncio.Lock())

    def find(self, instance_id: UUID) -> object | None:
        return self.running.get(instance_id)

    async def launch(self, spec: InstanceSpec) -> tuple[object, bool]:
        self.events.append("launch:start")
        await asyncio.sleep(0)
        marker = object()
        self.running[spec.instance_id] = marker
        self.events.append("launch:done")
        return marker, True

    async def restart(self, spec: InstanceSpec) -> object:
        self.events.append("restart:start")
        await asyncio.sleep(0)
        marker = object()
        self.running[spec.instance_id] = marker
        self.events.append("restart:done")
        return marker

    async def stop(self, instance_id: UUID) -> None:
        self.events.append("stop")
        self.running.pop(instance_id, None)
        self.stopped.append(instance_id)


def _dummy_spec(instance_id: UUID) -> InstanceSpec:
    return cast(InstanceSpec, type("Spec", (), {"instance_id": instance_id})())


def _fake_instance(instance_id: UUID) -> Instance:
    now = utcnow()
    row = Instance(
        id=instance_id,
        name="opcua-race",
        description="",
        endpoint_path="/dt",
        port=48400,
        namespace_uri="urn:dt:race",
        security_policies=["NoSecurity"],
        is_anonymous_allowed=True,
        is_autostart=False,
        desired_state="stopped",
        has_pending_restart=False,
    )
    row.created_at = now
    row.updated_at = now
    return row


def _fake_node(instance_id: UUID, node_id: UUID, access_level: int = 1) -> Node:
    now = utcnow()
    row = Node(
        id=node_id,
        instance_id=instance_id,
        parent_id=None,
        browse_name="Temp",
        node_class="variable",
        identifier="Temp",
        identifier_kind="string",
        data_type="double",
        value_rank=-1,
        array_dimensions=None,
        access_level=access_level,
        initial_value={"v": 0.0},
        description="",
    )
    row.created_at = now
    row.updated_at = now
    return row


async def test_settle_stops_launched_server_when_instance_row_disappeared(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-038: _settle 遇到库行已删除时必须回滚停服，防止孤儿端口监听。"""
    instance_id = uuid4()
    database = _FakeDatabase()
    supervisor = _SharedLockSupervisor()
    realtime = cast(RealtimeClient, AsyncMock(spec=RealtimeClient))
    service = InstanceService(
        database=cast(Database, database),
        supervisor=cast(InstanceSupervisor, supervisor),
        advertised_host="127.0.0.1",
        realtime=realtime,
    )

    async def _require(
        _session: AsyncSession, _id: UUID, *, should_lock: bool = False
    ) -> Instance:
        del should_lock
        raise InstanceNotFound("实例不存在")

    monkeypatch.setattr(
        service, "_load_spec", AsyncMock(return_value=_dummy_spec(instance_id))
    )
    monkeypatch.setattr(service, "_require", _require)

    running_stub = type(
        "Run", (), {"is_listening": AsyncMock(return_value=True)}
    )()
    monkeypatch.setattr(
        supervisor,
        "launch",
        AsyncMock(return_value=(running_stub, True)),
    )
    supervisor.running[instance_id] = running_stub

    with pytest.raises(InstanceNotFound):
        await service.start_instance(instance_id)

    assert supervisor.stopped == [instance_id]
    assert supervisor.find(instance_id) is None


async def test_create_node_and_start_instance_serialize_on_operation_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-040: create_node 与 start_instance 按实例锁串行，避免脑裂删库。"""
    instance_id = uuid4()
    database = _FakeDatabase()
    supervisor = _SharedLockSupervisor()
    realtime = cast(RealtimeClient, AsyncMock(spec=RealtimeClient))
    instances = InstanceService(
        database=cast(Database, database),
        supervisor=cast(InstanceSupervisor, supervisor),
        advertised_host="127.0.0.1",
        realtime=realtime,
    )
    nodes = NodeService(
        database=cast(Database, database),
        supervisor=cast(InstanceSupervisor, supervisor),
    )

    entered_activate = asyncio.Event()
    release_activate = asyncio.Event()

    async def _refresh(row: Node) -> None:
        now = utcnow()
        row.id = uuid4()
        row.created_at = now
        row.updated_at = now

    database.session_mock.refresh.side_effect = _refresh
    monkeypatch.setattr(nodes, "_require_instance", AsyncMock())
    monkeypatch.setattr(nodes, "_guard_identifier", AsyncMock())
    monkeypatch.setattr(nodes, "_guard_property_browse_name", AsyncMock())
    monkeypatch.setattr(
        nodes, "_parent_identifier", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.touch_address_space",
        AsyncMock(),
    )

    async def _activate(
        _instance_id: UUID, _node_id: UUID, _definition: object
    ) -> None:
        supervisor.events.append("activate:start")
        entered_activate.set()
        await release_activate.wait()
        supervisor.events.append("activate:done")

    monkeypatch.setattr(nodes._sync, "activate", _activate)

    async def _load_spec(_id: UUID) -> InstanceSpec:
        supervisor.events.append("start:load_spec")
        return _dummy_spec(_id)

    monkeypatch.setattr(instances, "_load_spec", _load_spec)
    monkeypatch.setattr(
        instances,
        "_settle",
        AsyncMock(return_value=object()),
    )

    payload = NodeCreateIn(
        identifier="TempRace",
        browse_name="TempRace",
        data_type="double",
    )
    create_task = asyncio.create_task(nodes.create_node(instance_id, payload))
    await asyncio.wait_for(entered_activate.wait(), timeout=1.0)
    start_task = asyncio.create_task(instances.start_instance(instance_id))
    await asyncio.sleep(0)
    # ⚠ create_node 尚未退出操作锁，start_instance 绝不能提前读库起服
    assert "start:load_spec" not in supervisor.events
    release_activate.set()
    await asyncio.gather(create_task, start_task)
    assert supervisor.events.index("activate:done") < supervisor.events.index(
        "start:load_spec"
    )


async def test_concurrent_update_node_preserves_access_level_commit_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BUG-043: 并发切换 access_level 时按提交顺序热改，杜绝权限倒挂。"""
    instance_id = uuid4()
    node_id = uuid4()
    database = _FakeDatabase()
    supervisor = _SharedLockSupervisor()
    nodes = NodeService(
        database=cast(Database, database),
        supervisor=cast(InstanceSupervisor, supervisor),
    )
    instance_row = _fake_instance(instance_id)
    node_row = _fake_node(instance_id, node_id, access_level=1)

    monkeypatch.setattr(
        nodes, "_require_instance", AsyncMock(return_value=instance_row)
    )
    monkeypatch.setattr(
        nodes, "_require_node", AsyncMock(return_value=node_row)
    )
    monkeypatch.setattr(nodes, "_restart_fields", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.touch_address_space",
        AsyncMock(),
    )

    applied_order: list[bool] = []
    first_rewrite_started = asyncio.Event()
    release_first_rewrite = asyncio.Event()

    async def _rewrite_access(
        _instance_id: UUID, _identifier: str, *, is_writable: bool
    ) -> bool:
        if is_writable:
            first_rewrite_started.set()
            await release_first_rewrite.wait()
        applied_order.append(is_writable)
        return True

    monkeypatch.setattr(nodes._sync, "rewrite_access", _rewrite_access)

    grant_task = asyncio.create_task(
        nodes.update_node(instance_id, node_id, NodeUpdateIn(access_level=3))
    )
    await asyncio.wait_for(first_rewrite_started.wait(), timeout=1.0)
    revoke_task = asyncio.create_task(
        nodes.update_node(instance_id, node_id, NodeUpdateIn(access_level=1))
    )
    await asyncio.sleep(0)
    # 第二次撤销写权限必须等待第一次热改完成，避免后发先至反被第一次覆盖成可写
    assert applied_order == []
    release_first_rewrite.set()
    await asyncio.gather(grant_task, revoke_task)
    assert applied_order == [True, False]
    assert node_row.access_level == 1


async def test_cold_update_node_does_not_block_on_inflight_restart_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """实例重建持有 operation_lock 期间，纯冷字段 update_node 不阻塞。"""
    instance_id = uuid4()
    node_id = uuid4()
    database = _FakeDatabase()
    supervisor = _SharedLockSupervisor()
    nodes = NodeService(
        database=cast(Database, database),
        supervisor=cast(InstanceSupervisor, supervisor),
    )
    instance_row = _fake_instance(instance_id)
    node_row = _fake_node(instance_id, node_id, access_level=1)

    monkeypatch.setattr(
        nodes, "_require_instance", AsyncMock(return_value=instance_row)
    )
    monkeypatch.setattr(
        nodes, "_require_node", AsyncMock(return_value=node_row)
    )
    monkeypatch.setattr(nodes, "_guard_property_browse_name", AsyncMock())
    monkeypatch.setattr(
        nodes, "_restart_fields", AsyncMock(return_value=["browse_name"])
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service"
        ".instance_crud.touch_address_space",
        AsyncMock(),
    )

    async with supervisor.operation_lock(instance_id):
        result = await asyncio.wait_for(
            nodes.update_node(
                instance_id, node_id, NodeUpdateIn(browse_name="Renamed")
            ),
            timeout=1.0,
        )

    assert result.node.browse_name == "Renamed"
    assert result.pending_fields == ["browse_name"]

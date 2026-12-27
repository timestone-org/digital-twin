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
        """初始化模拟异步会话对象。"""
        self.session_mock = AsyncMock(spec=AsyncSession)

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """产出模拟异步会话上下文。"""
        yield self.session_mock


class _SharedLockSupervisor:
    """提供实例级操作锁并记录生命周期调用轨迹的替身。"""

    def __init__(self) -> None:
        """初始化锁映射、事件日志与运行实例表。"""
        self._operation_locks: dict[UUID, asyncio.Lock] = {}
        self.events: list[str] = []
        self.stopped: list[UUID] = []
        self.running: dict[UUID, object] = {}

    def operation_lock(self, instance_id: UUID) -> asyncio.Lock:
        """获取或创建指定实例的操作锁。Args: instance_id。"""
        return self._operation_locks.setdefault(instance_id, asyncio.Lock())

    def find(self, instance_id: UUID) -> object | None:
        """按实例标识查找模拟运行对象。Args: instance_id。"""
        return self.running.get(instance_id)

    async def launch(self, spec: InstanceSpec) -> tuple[object, bool]:
        """模拟启动实例并记录起止轨迹。Args: spec。"""
        self.events.append("launch:start")
        await asyncio.sleep(0)
        marker = object()
        self.running[spec.instance_id] = marker
        self.events.append("launch:done")
        return marker, True

    async def restart(self, spec: InstanceSpec) -> object:
        """模拟重启实例并记录起止轨迹。Args: spec。"""
        self.events.append("restart:start")
        await asyncio.sleep(0)
        marker = object()
        self.running[spec.instance_id] = marker
        self.events.append("restart:done")
        return marker

    async def stop(self, instance_id: UUID) -> None:
        """模拟停止实例并移除运行记录。Args: instance_id。"""
        self.events.append("stop")
        self.running.pop(instance_id, None)
        self.stopped.append(instance_id)


def _dummy_spec(instance_id: UUID) -> InstanceSpec:
    """构造仅含实例标识的规格替身。Args: instance_id。"""
    return cast(InstanceSpec, type("Spec", (), {"instance_id": instance_id})())


def _fake_instance(instance_id: UUID) -> Instance:
    """构造测试用实例模型对象。Args: instance_id。"""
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
    """构造测试用节点模型对象。Args: instance_id, node_id, access_level。"""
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
    """验证实例行已删除时启动收尾会回滚停服。Args: monkeypatch。"""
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
        """模拟目标实例不存在。Args: _session, _id, should_lock。"""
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
    """验证建节点与起实例按实例操作锁串行。Args: monkeypatch。"""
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
        """填充模拟节点标识与时间。Args: row。"""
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
        """阻塞激活以测锁互斥。Args: _instance_id, _node_id, _definition。"""
        supervisor.events.append("activate:start")
        entered_activate.set()
        await release_activate.wait()
        supervisor.events.append("activate:done")

    monkeypatch.setattr(nodes._sync, "activate", _activate)

    async def _load_spec(_id: UUID) -> InstanceSpec:
        """记录启动读库并返回测试规格。Args: _id。"""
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
    assert "start:load_spec" not in supervisor.events
    release_activate.set()
    await asyncio.gather(create_task, start_task)
    assert supervisor.events.index("activate:done") < supervisor.events.index(
        "start:load_spec"
    )


async def test_concurrent_update_node_preserves_access_level_commit_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证并发更新访问级别按提交顺序生效。Args: monkeypatch。"""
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
        """记录写权限热改顺序。Args: _instance_id, _identifier, is_writable。"""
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
    assert applied_order == []
    release_first_rewrite.set()
    await asyncio.gather(grant_task, revoke_task)
    assert applied_order == [True, False]
    assert node_row.access_level == 1


async def test_cold_update_node_does_not_block_on_inflight_restart_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证实例重建锁持有期间纯冷字段更新不阻塞。Args: monkeypatch。"""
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


async def test_stop_restart_and_autostart_use_supervisor_operation_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证停止、重启与自启实例均直接使用监督器操作锁。Args: monkeypatch。"""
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
    row = _fake_instance(instance_id)
    monkeypatch.setattr(service, "_require", AsyncMock(return_value=row))
    monkeypatch.setattr(
        service, "_load_spec", AsyncMock(return_value=_dummy_spec(instance_id))
    )
    monkeypatch.setattr(service, "_settle", AsyncMock(return_value=object()))
    monkeypatch.setattr(service, "_record_autostart", AsyncMock())
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.instance_service"
        ".instance_crud.autostart_set",
        AsyncMock(return_value=[row]),
    )

    await service.stop_instance(instance_id)
    await service.restart_instance(instance_id)
    await service.autostart()

    assert instance_id in supervisor._operation_locks
    assert supervisor.stopped == [instance_id]
    assert "restart:done" in supervisor.events
    assert "launch:done" in supervisor.events

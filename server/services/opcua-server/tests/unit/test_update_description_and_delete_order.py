"""验证实例与节点清空描述及删除节点先落库后摘除运行态的回归测试。"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from opcua_server.apps.instance.errors import NodeNotFound
from opcua_server.apps.instance.models import Instance, Node
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.schemas import InstanceUpdateIn, NodeUpdateIn
from opcua_server.apps.instance.services.instance_service import _apply_update
from opcua_server.apps.instance.services.node_service import (
    NodeRuntimeSync,
    NodeService,
    _apply_node_update,
)


class _RecordingDatabase:
    """记录事务进入、提交与回滚顺序的数据库测试替身。"""

    def __init__(
        self,
        events: list[str],
        *,
        fail_commit_on_delete: Exception | None = None,
    ) -> None:
        """初始化事务事件记录器与删行提交异常配置。

        Args: events, fail_commit_on_delete。
        """
        self._events = events
        self._fail_commit_on_delete = fail_commit_on_delete
        self.session_mock = AsyncMock(spec=AsyncSession)

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """提供记录提交与回滚事件的模拟数据库会话。"""
        self._events.append("session:enter")
        try:
            yield self.session_mock
        except Exception:
            self._events.append("session:rollback")
            raise
        if (
            self._fail_commit_on_delete is not None
            and "db:delete" in self._events
        ):
            self._events.append("session:commit_failed")
            raise self._fail_commit_on_delete
        self._events.append("session:commit")


def _make_instance(
    instance_id: UUID,
    *,
    description: str | None = "原实例描述",
    has_pending_restart: bool = False,
) -> Instance:
    """构造实例模型测试对象。

    Args: instance_id, description, has_pending_restart。
    """
    now = datetime.now(UTC)
    row = Instance(
        id=instance_id,
        name="line-1",
        description=description,
        endpoint_path="/dt",
        port=4840,
        namespace_uri="urn:test:line1",
        security_policies=["NoSecurity"],
        is_anonymous_allowed=True,
        is_autostart=False,
        desired_state="running",
        has_pending_restart=has_pending_restart,
    )
    row.created_at = now
    row.updated_at = now
    return row


def _make_node(
    instance_id: UUID,
    node_id: UUID,
    *,
    description: str | None = "原节点描述",
) -> Node:
    """构造节点模型测试对象。Args: instance_id, node_id, description。"""
    now = datetime.now(UTC)
    row = Node(
        id=node_id,
        instance_id=instance_id,
        parent_id=None,
        browse_name="Temp",
        node_class="variable",
        identifier="Temp01",
        identifier_kind="string",
        data_type="double",
        value_rank=-1,
        array_dimensions=None,
        access_level=3,
        initial_value={"value": 20.5},
        description=description,
    )
    row.created_at = now
    row.updated_at = now
    return row


def test_instance_update_clears_description_on_explicit_null() -> None:
    """验证实例更新显式传 null 时清空描述，未传时保留原值且非空字段不受影响。"""
    row = _make_instance(uuid4(), description="初始说明")

    _apply_update(row, InstanceUpdateIn(name="line-2"))
    assert row.name == "line-2"
    assert row.description == "初始说明"

    _apply_update(
        row,
        InstanceUpdateIn.model_validate({"name": None, "description": None}),
    )
    assert row.name == "line-2"
    assert row.description is None

    _apply_update(row, InstanceUpdateIn.model_validate({"description": None}))
    assert row.description is None

    _apply_update(row, InstanceUpdateIn(description="新说明"))
    assert row.description == "新说明"


def test_node_update_clears_description_while_retaining_null_initial() -> None:
    """验证节点更新传 null 清空描述，并保持 initial_value 与 data_type 原值。"""
    row = _make_node(uuid4(), uuid4(), description="旧节点说明")

    changed_other = _apply_node_update(row, NodeUpdateIn(browse_name="Temp2"))
    assert row.description == "旧节点说明"
    assert changed_other == frozenset({"browse_name"})

    changed_clear = _apply_node_update(
        row,
        NodeUpdateIn.model_validate(
            {
                "description": None,
                "initial_value": None,
                "data_type": None,
            }
        ),
    )
    assert row.description is None
    assert row.initial_value == {"value": 20.5}
    assert row.data_type == "double"
    assert changed_clear == frozenset({"description"})

    changed_noop = _apply_node_update(
        row, NodeUpdateIn.model_validate({"description": None})
    )
    assert row.description is None
    assert changed_noop == frozenset()

    changed_set = _apply_node_update(
        row, NodeUpdateIn(description="新节点说明")
    )
    assert row.description == "新节点说明"
    assert changed_set == frozenset({"description"})


async def test_update_node_null_description_touches_address_space(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证清空节点描述推进地址空间修订号且不触发待重启。

    Args: monkeypatch。
    """
    instance_id, node_id = uuid4(), uuid4()
    events: list[str] = []
    database = _RecordingDatabase(events)
    instance_row = _make_instance(instance_id)
    node_row = _make_node(instance_id, node_id, description="待清空")
    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            find=lambda _id: SimpleNamespace(node_definition=lambda _k: None),
            operation_lock=lambda _id: asyncio.Lock(),
        ),
    )
    service = NodeService(
        database=cast(Database, database), supervisor=supervisor
    )
    touch_mock = AsyncMock()
    monkeypatch.setattr(
        service, "_require_instance", AsyncMock(return_value=instance_row)
    )
    monkeypatch.setattr(
        service, "_require_node", AsyncMock(return_value=node_row)
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service"
        ".instance_crud.touch_address_space",
        touch_mock,
    )

    result = await service.update_node(
        instance_id,
        node_id,
        NodeUpdateIn.model_validate({"description": None}),
    )
    assert result.node.description is None
    assert result.pending_fields == []
    assert instance_row.has_pending_restart is False
    touch_mock.assert_awaited_once()


async def test_delete_node_commits_db_before_runtime_deactivate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除节点先在事务内删行并提交，再摘除运行态节点。

    Args: monkeypatch。
    """
    instance_id, node_id = uuid4(), uuid4()
    events: list[str] = []
    lock_flags: list[bool] = []
    database = _RecordingDatabase(events)
    instance_row = _make_instance(instance_id, has_pending_restart=False)
    node_row = _make_node(instance_id, node_id)
    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            find=lambda _id: None,
            operation_lock=lambda _id: asyncio.Lock(),
        ),
    )
    service = NodeService(
        database=cast(Database, database), supervisor=supervisor
    )

    async def fake_require_instance(
        _session: AsyncSession, _id: UUID, *, should_lock: bool = False
    ) -> Instance:
        """记录实例行锁参数并返回测试实例。Args: _session, _id, should_lock。"""
        lock_flags.append(should_lock)
        return instance_row

    async def fake_delete(_session: AsyncSession, _row: Node) -> None:
        """记录删行事件。Args: _session, _row。"""
        events.append("db:delete")

    async def fake_touch(_session: AsyncSession, _id: UUID) -> None:
        """记录修订号推进事件。Args: _session, _id。"""
        events.append("db:touch")

    async def fake_deactivate(_id: UUID, _identifier: str) -> bool:
        """记录运行态摘除事件。Args: _id, _identifier。"""
        events.append("runtime:deactivate")
        return True

    monkeypatch.setattr(service, "_require_instance", fake_require_instance)
    monkeypatch.setattr(
        service, "_require_node", AsyncMock(return_value=node_row)
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.node_crud.delete",
        fake_delete,
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service"
        ".instance_crud.touch_address_space",
        fake_touch,
    )
    monkeypatch.setattr(service._sync, "deactivate", fake_deactivate)

    await service.delete_node(instance_id, node_id)

    assert lock_flags == [True]
    assert events == [
        "session:enter",
        "db:delete",
        "db:touch",
        "session:commit",
        "runtime:deactivate",
    ]


async def test_delete_node_skips_runtime_deactivate_when_db_commit_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删行提交失败时不会提前摘除运行态节点。Args: monkeypatch。"""
    instance_id, node_id = uuid4(), uuid4()
    events: list[str] = []
    database = _RecordingDatabase(
        events, fail_commit_on_delete=RuntimeError("db commit failed")
    )
    instance_row = _make_instance(instance_id)
    node_row = _make_node(instance_id, node_id)
    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            find=lambda _id: None,
            operation_lock=lambda _id: asyncio.Lock(),
        ),
    )
    service = NodeService(
        database=cast(Database, database), supervisor=supervisor
    )
    deactivate_mock = AsyncMock(return_value=True)
    monkeypatch.setattr(
        service, "_require_instance", AsyncMock(return_value=instance_row)
    )
    monkeypatch.setattr(
        service, "_require_node", AsyncMock(return_value=node_row)
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.node_crud.delete",
        AsyncMock(side_effect=lambda _s, _r: events.append("db:delete")),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service"
        ".instance_crud.touch_address_space",
        AsyncMock(side_effect=lambda _s, _i: events.append("db:touch")),
    )
    monkeypatch.setattr(service._sync, "deactivate", deactivate_mock)

    with pytest.raises(RuntimeError, match="db commit failed"):
        await service.delete_node(instance_id, node_id)

    deactivate_mock.assert_not_awaited()
    assert events == [
        "session:enter",
        "db:delete",
        "db:touch",
        "session:commit_failed",
    ]


async def test_delete_node_reconciles_pending_restart_after_deactivate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证实例处于待重启时在运行态节点摘除成功后复核待重启标记。

    Args: monkeypatch。
    """
    instance_id, node_id = uuid4(), uuid4()
    events: list[str] = []
    database = _RecordingDatabase(events)
    instance_row = _make_instance(instance_id, has_pending_restart=True)
    node_row = _make_node(instance_id, node_id)
    running = SimpleNamespace()
    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            find=lambda _id: running,
            operation_lock=lambda _id: asyncio.Lock(),
        ),
    )
    service = NodeService(
        database=cast(Database, database), supervisor=supervisor
    )

    async def fake_deactivate(_id: UUID, _identifier: str) -> bool:
        """记录运行态节点摘除并返回成功。Args: _id, _identifier。"""
        events.append("runtime:deactivate")
        return True

    async def fake_reconcile(
        _session: AsyncSession, _instance: Instance, _running: object
    ) -> None:
        """记录待重启复核事件。Args: _session, _instance, _running。"""
        events.append("db:reconcile")

    monkeypatch.setattr(
        service, "_require_instance", AsyncMock(return_value=instance_row)
    )
    monkeypatch.setattr(
        service, "_require_node", AsyncMock(return_value=node_row)
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.node_crud.delete",
        AsyncMock(side_effect=lambda _s, _r: events.append("db:delete")),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service"
        ".instance_crud.touch_address_space",
        AsyncMock(side_effect=lambda _s, _i: events.append("db:touch")),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.get",
        AsyncMock(return_value=instance_row),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.reconcile_node_state",
        fake_reconcile,
    )
    monkeypatch.setattr(service._sync, "deactivate", fake_deactivate)

    await service.delete_node(instance_id, node_id)

    assert events == [
        "session:enter",
        "db:delete",
        "db:touch",
        "session:commit",
        "runtime:deactivate",
        "session:enter",
        "db:reconcile",
        "session:commit",
    ]


async def test_delete_node_marks_pending_restart_when_deactivate_fails(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证落库后运行态摘除失败时保留已删事实并转待重启。

    Args: monkeypatch, caplog。
    """
    instance_id, node_id = uuid4(), uuid4()
    events: list[str] = []
    database = _RecordingDatabase(events)
    instance_row = _make_instance(instance_id, has_pending_restart=False)
    node_row = _make_node(instance_id, node_id)

    class _FailingRunning:
        """模拟运行态移除节点失败的实例替身。"""

        async def remove_node(self, _identifier: str) -> None:
            """记录移除尝试并抛出运行态异常。Args: _identifier。"""
            events.append("runtime:remove_failed")
            raise RuntimeError("asyncua delete failed")

    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            find=lambda _id: _FailingRunning(),
            operation_lock=lambda _id: asyncio.Lock(),
        ),
    )
    service = NodeService(
        database=cast(Database, database), supervisor=supervisor
    )
    reconcile_mock = AsyncMock()
    monkeypatch.setattr(
        service, "_require_instance", AsyncMock(return_value=instance_row)
    )
    monkeypatch.setattr(
        service, "_require_node", AsyncMock(return_value=node_row)
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.node_crud.delete",
        AsyncMock(side_effect=lambda _s, _r: events.append("db:delete")),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service"
        ".instance_crud.touch_address_space",
        AsyncMock(side_effect=lambda _s, _i: events.append("db:touch")),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.get",
        AsyncMock(return_value=instance_row),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.reconcile_node_state",
        reconcile_mock,
    )

    with caplog.at_level(logging.WARNING):
        await service.delete_node(instance_id, node_id)

    assert instance_row.has_pending_restart is True
    assert "opcua_node_deactivate_degraded" in caplog.text
    reconcile_mock.assert_not_awaited()
    assert events == [
        "session:enter",
        "db:delete",
        "db:touch",
        "session:commit",
        "runtime:remove_failed",
        "session:enter",
        "session:commit",
    ]


async def test_deactivate_return_values_across_runtime_outcomes(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证节点运行态停用在停机、正常移除、缺失与异常时的返回结果。

    Args: monkeypatch, caplog。
    """
    instance_id = uuid4()
    events: list[str] = []
    database = _RecordingDatabase(events)
    instance_row = _make_instance(instance_id, has_pending_restart=False)
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.get",
        AsyncMock(return_value=instance_row),
    )

    stopped_sync = NodeRuntimeSync(
        database=cast(Database, database),
        supervisor=cast(
            InstanceSupervisor, SimpleNamespace(find=lambda _id: None)
        ),
    )
    assert await stopped_sync.deactivate(instance_id, "Temp01") is True

    ok_running = SimpleNamespace(remove_node=AsyncMock())
    ok_sync = NodeRuntimeSync(
        database=cast(Database, database),
        supervisor=cast(
            InstanceSupervisor, SimpleNamespace(find=lambda _id: ok_running)
        ),
    )
    assert await ok_sync.deactivate(instance_id, "Temp01") is True
    ok_running.remove_node.assert_awaited_once_with("Temp01")

    absent_running = SimpleNamespace(
        remove_node=AsyncMock(side_effect=NodeNotFound("missing"))
    )
    absent_sync = NodeRuntimeSync(
        database=cast(Database, database),
        supervisor=cast(
            InstanceSupervisor, SimpleNamespace(find=lambda _id: absent_running)
        ),
    )
    with caplog.at_level(logging.WARNING):
        assert await absent_sync.deactivate(instance_id, "Temp01") is True
    assert "opcua_node_absent_in_runtime" in caplog.text
    assert instance_row.has_pending_restart is False

    failing_running = SimpleNamespace(
        remove_node=AsyncMock(side_effect=RuntimeError("boom"))
    )
    failing_sync = NodeRuntimeSync(
        database=cast(Database, database),
        supervisor=cast(
            InstanceSupervisor,
            SimpleNamespace(find=lambda _id: failing_running),
        ),
    )
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        assert await failing_sync.deactivate(instance_id, "Temp01") is False
    assert "opcua_node_deactivate_degraded" in caplog.text
    assert instance_row.has_pending_restart is True

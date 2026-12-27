"""节点值 JSON 安全化与同级 property BrowseName 唯一性单元测试。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from asyncua import ua
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from lib.errors import Conflict
from lib.web import ApiResponse
from opcua_server.apps.instance.errors import (
    NodeIdentifierTaken,
    NodeNotFound,
    NodeNotWritable,
    NodeValueRejected,
)
from opcua_server.apps.instance.models import Instance
from opcua_server.apps.instance.runtime.addressspace import (
    BuiltNode,
    NodeDefinition,
    read_node_value,
)
from opcua_server.apps.instance.runtime.datatypes import json_safe_value
from opcua_server.apps.instance.runtime.instance import (
    InstanceSpec,
    RunningInstance,
    SecurityProfile,
    _vanished,
)
from opcua_server.apps.instance.runtime.sessions import SessionRegistry
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.schemas import (
    NodeCreateIn,
    NodeUpdateIn,
    NodeValueOut,
    NodeWriteItemIn,
)
from opcua_server.apps.instance.services.node_batch import NodeBatchService
from opcua_server.apps.instance.services.node_service import NodeService
from opcua_server.apps.instance.services.presenter import (
    pending_fields_of,
    to_instance_out,
)


class _FakeDb:
    """提供预设会话的数据库测试替身。"""

    def __init__(self, session: AsyncSession) -> None:
        """保存测试用异步会话对象。Args: session。"""
        self._session = session

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """提供模拟异步数据库会话上下文。"""
        yield self._session


def _node_row(
    instance_id: UUID,
    node_id: UUID,
    *,
    browse_name: str,
    access_level: int = 1,
) -> SimpleNamespace:
    """构造节点更新测试用的模拟节点记录。

    Args: instance_id, node_id, browse_name, access_level。
    """
    now = datetime.now(UTC)
    return SimpleNamespace(
        id=node_id,
        instance_id=instance_id,
        parent_id=None,
        browse_name=browse_name,
        node_class="variable",
        identifier="temp",
        identifier_kind="string",
        data_type="double",
        value_rank=-1,
        array_dimensions=None,
        access_level=access_level,
        initial_value={"value": 0.0},
        description=None,
        created_at=now,
        updated_at=now,
    )


def test_json_safe_value_handles_non_utf8_bytes_and_containers() -> None:
    """非 UTF-8 字节串转为合法 UTF-8 文本，Pydantic 序列化不再抛 500。"""
    converted = json_safe_value(b"\x80\xff")
    assert converted == "\ufffd\ufffd"
    assert json_safe_value(b"hello") == "hello"
    assert json_safe_value((b"\x80", {"raw": bytearray(b"\xff")})) == [
        "\ufffd",
        {"raw": "\ufffd"},
    ]
    envelope = ApiResponse[NodeValueOut](
        code=0,
        message="ok",
        data=NodeValueOut(
            identifier="raw",
            node_id="ns=2;s=raw",
            value=converted,
            data_type="byte_string",
            is_live=True,
        ),
        trace_id="trace-1",
    )
    assert (
        "\\ufffd" in envelope.model_dump_json()
        or "\ufffd" in envelope.model_dump_json()
    )


async def test_read_value_serializes_non_utf8_byte_string(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """管理面读取非 UTF-8 字节串时返回可 JSON 序列化响应。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    running = SimpleNamespace(
        read_value_with_type=AsyncMock(
            return_value=(b"\x80\xff", "byte_string")
        )
    )
    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(find=lambda _id: running),
    )
    service = NodeService(
        database=cast(Database, _FakeDb(session)), supervisor=supervisor
    )
    node_row = SimpleNamespace(
        identifier="raw",
        identifier_kind="string",
        data_type="byte_string",
        initial_value={"v": ""},
    )
    monkeypatch.setattr(
        service, "_require_node", AsyncMock(return_value=node_row)
    )

    out = await service.read_value(uuid4(), uuid4())
    assert out.is_live is True
    assert out.value == "\ufffd\ufffd"
    assert out.model_dump_json()


async def test_batch_write_returns_json_safe_bytes_value(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """批量写值返回字节串时转换为 JSON 安全文本。Args: monkeypatch。"""
    instance_id, node_id = uuid4(), uuid4()
    running = SimpleNamespace(write_value=AsyncMock(return_value=b"\x80\xff"))
    supervisor = cast(
        InstanceSupervisor, SimpleNamespace(find=lambda _id: running)
    )
    service = NodeBatchService(
        database=cast(Database, SimpleNamespace()), supervisor=supervisor
    )
    facts = {
        node_id: SimpleNamespace(
            identifier="raw",
            node_id="ns=2;s=raw",
            data_type="byte_string",
            is_writable=True,
        )
    }
    monkeypatch.setattr(service, "_load", AsyncMock(return_value=facts))

    out = await service.write_many(
        instance_id, [NodeWriteItemIn(id=node_id, value="ok")]
    )
    assert out.written_count == 1
    assert out.items[0].value == "\ufffd\ufffd"
    assert out.model_dump_json()


async def test_create_and_update_reject_duplicate_property_browse_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """同级 property BrowseName 重复在新建与更新时均返回冲突。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            find=lambda _id: None,
            operation_lock=lambda _id: asyncio.Lock(),
        ),
    )
    service = NodeService(
        database=cast(Database, _FakeDb(session)), supervisor=supervisor
    )
    monkeypatch.setattr(service, "_require_instance", AsyncMock())
    monkeypatch.setattr(service, "_guard_identifier", AsyncMock())
    monkeypatch.setattr(
        service, "_parent_identifier", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.node_crud.has_property_browse_name_conflict",
        AsyncMock(return_value=True),
    )

    instance_id, node_id = uuid4(), uuid4()
    with pytest.raises(Conflict, match="属性节点"):
        await service.create_node(
            instance_id,
            NodeCreateIn(
                identifier="p2",
                browse_name="Unit",
                node_class="property",
                data_type="string",
            ),
        )

    existing = SimpleNamespace(
        id=node_id,
        parent_id=None,
        node_class="property",
        browse_name="OldUnit",
        data_type="string",
        initial_value={"v": "C"},
    )
    monkeypatch.setattr(
        service, "_require_node", AsyncMock(return_value=existing)
    )
    with pytest.raises(Conflict, match="属性节点"):
        await service.update_node(
            instance_id, node_id, NodeUpdateIn(browse_name="Unit")
        )


def test_vanished_maps_status_codes_precisely() -> None:
    """只有节点不存在状态码映射为 404，其余状态码不得误报 NodeNotFound。"""
    for code in (
        ua.StatusCodes.BadNodeIdUnknown,
        ua.StatusCodes.BadNodeIdInvalid,
    ):
        with pytest.raises(NodeNotFound), _vanished("n1"):
            raise ua.UaStatusCodeError(code)

    with pytest.raises(NodeNotWritable), _vanished("n1"):
        raise ua.UaStatusCodeError(ua.StatusCodes.BadNotWritable)

    with pytest.raises(NodeValueRejected), _vanished("n1"):
        raise ua.UaStatusCodeError(ua.StatusCodes.BadSensorFailure)


async def test_object_node_and_bad_quality_variable_reads_and_writes() -> None:
    """object 节点读写与 Bad 质量变量读取不得误报 404 NodeNotFound。"""
    spec = InstanceSpec(
        instance_id=uuid4(),
        name="inst-1",
        endpoint_path="line1",
        port=4840,
        namespace_uri="urn:test",
    )
    running = RunningInstance(spec, pki=cast("Any", SimpleNamespace()))
    running._server = cast("Any", object())

    obj_def = NodeDefinition(
        identifier="folder1",
        browse_name="Folder1",
        node_class="object",
        is_writable=True,
    )
    running._nodes["folder1"] = BuiltNode(
        definition=obj_def, handle=SimpleNamespace()
    )
    assert await running.read_value_with_type("folder1") == (None, None)
    with pytest.raises(NodeNotWritable):
        await running.write_value("folder1", 1)

    bad_quality_dv = ua.DataValue(
        Value=ua.Variant(42.5, ua.VariantType.Double),
        StatusCode_=ua.StatusCode(ua.StatusCodes.BadSensorFailure),
    )
    bad_quality_handle = SimpleNamespace(
        read_data_value=AsyncMock(return_value=bad_quality_dv)
    )
    var_def = NodeDefinition(
        identifier="sensor1",
        browse_name="Sensor1",
        data_type="double",
        node_class="variable",
    )
    running._nodes["sensor1"] = BuiltNode(
        definition=var_def, handle=bad_quality_handle
    )
    assert await running.read_value_with_type("sensor1") == (42.5, "double")

    missing_dv = ua.DataValue(
        StatusCode_=ua.StatusCode(ua.StatusCodes.BadNodeIdUnknown)
    )
    missing_handle = SimpleNamespace(
        read_data_value=AsyncMock(return_value=missing_dv)
    )
    with pytest.raises(ua.UaStatusCodeError):
        await read_node_value(
            BuiltNode(definition=var_def, handle=missing_handle)
        )


def test_node_definition_matches_effective_type_and_object_writable() -> None:
    """NodeDefinition.matches 使用有效类型，且忽略无值 object 节点的可写位。"""
    active_var = NodeDefinition(
        identifier="s1", browse_name="S1", data_type=None, initial_value="ok"
    )
    saved_var = NodeDefinition(
        identifier="s1",
        browse_name="S1",
        data_type="string",
        initial_value="ok",
    )
    assert saved_var.matches(active_var) is True

    active_folder = NodeDefinition(
        identifier="o1",
        browse_name="O1",
        node_class="object",
        is_writable=False,
    )
    saved_folder = NodeDefinition(
        identifier="o1",
        browse_name="O1",
        node_class="object",
        is_writable=True,
    )
    assert saved_folder.matches(active_folder) is True


async def test_update_node_reconciles_pending_restart_after_hot_access_sync(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """access_level 热改完成后复核并清除残留待重启标记。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    instance_id, node_id = uuid4(), uuid4()
    instance = SimpleNamespace(id=instance_id, has_pending_restart=True)
    row = _node_row(instance_id, node_id, browse_name="Orig", access_level=1)
    running = SimpleNamespace(
        matches_nodes=lambda _defs: True,
        has_same_config=lambda _spec: True,
    )
    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            find=lambda _id: running,
            operation_lock=lambda _id: asyncio.Lock(),
        ),
    )
    service = NodeService(
        database=cast(Database, _FakeDb(session)), supervisor=supervisor
    )
    monkeypatch.setattr(
        service, "_require_instance", AsyncMock(return_value=instance)
    )
    monkeypatch.setattr(service, "_require_node", AsyncMock(return_value=row))
    monkeypatch.setattr(service, "_restart_fields", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.touch_address_space",
        AsyncMock(),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.get",
        AsyncMock(return_value=instance),
    )
    reconcile_mock = AsyncMock()
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.reconcile_node_state",
        reconcile_mock,
    )
    monkeypatch.setattr(
        service._sync, "rewrite_access", AsyncMock(return_value=True)
    )

    out = await service.update_node(
        instance_id, node_id, NodeUpdateIn(access_level=3)
    )
    assert out.pending_fields == []
    reconcile_mock.assert_awaited_once()


@pytest.mark.parametrize(
    "kwargs",
    [
        {"value_rank": 2**31},
        {"array_dimensions": [-1]},
        {"array_dimensions": [2**31]},
        {"array_dimensions": [1] * 33},
    ],
)
def test_node_create_rejects_out_of_range_rank_and_dimensions(
    kwargs: dict[str, object],
) -> None:
    """越界秩及负维度或超长数组维度在输入校验时被拒绝。Args: kwargs。"""
    with pytest.raises(ValidationError):
        NodeCreateIn(
            identifier="n1",
            browse_name="N1",
            **kwargs,  # type: ignore[arg-type]  # 测试动态传参
        )


def test_node_create_accepts_valid_int32_rank_and_dimensions() -> None:
    """验证合法 32 位整数秩与数组维度可通过输入校验。"""
    model = NodeCreateIn(
        identifier="n1",
        browse_name="N1",
        value_rank=2**31 - 1,
        array_dimensions=[0, 2**31 - 1],
    )
    assert model.value_rank == 2**31 - 1
    assert model.array_dimensions == [0, 2**31 - 1]


async def test_guard_identifier_uses_sql_alias_check_for_numeric(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证节点标识查重对数值节点走单次别名查询且保持精确冲突优先。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    instance_id = uuid4()
    list_of_instance = AsyncMock(
        side_effect=AssertionError("不应全表拉取节点列表")
    )
    has_alias = AsyncMock(return_value=True)
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.node_crud.list_of_instance",
        list_of_instance,
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.node_crud.has_numeric_alias",
        has_alias,
    )

    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.node_crud.get_by_identifier",
        AsyncMock(return_value=object()),
    )
    with pytest.raises(NodeIdentifierTaken, match="标识 1 在本实例已被占用"):
        await NodeService._guard_identifier(
            session, instance_id, "1", "numeric"
        )
    has_alias.assert_not_awaited()

    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.node_crud.get_by_identifier",
        AsyncMock(return_value=None),
    )
    with pytest.raises(NodeIdentifierTaken, match="numeric NodeId"):
        await NodeService._guard_identifier(
            session, instance_id, "001", "numeric"
        )
    has_alias.assert_awaited_once_with(
        session, instance_id=instance_id, canonical_identifier="1"
    )

    has_alias.reset_mock()
    await NodeService._guard_identifier(session, instance_id, "abc", "string")
    has_alias.assert_not_awaited()


async def test_running_instance_node_ids_rejects_alias_and_restores_on_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证运行实例节点标识索引在热增删、失败回滚与停机时保持同步。

    Args: monkeypatch。
    """
    spec = InstanceSpec(
        instance_id=uuid4(),
        name="inst-ids",
        endpoint_path="line1",
        port=4840,
        namespace_uri="urn:test",
    )
    running = RunningInstance(spec, pki=cast("Any", SimpleNamespace()))
    fake_server = SimpleNamespace(
        get_objects_node=object,
        stop=AsyncMock(),
    )
    running._server = cast("Any", fake_server)
    existing = NodeDefinition(
        identifier="001",
        browse_name="LegacyOne",
        data_type="int32",
        identifier_kind="numeric",
    )
    built_existing = BuiltNode(definition=existing, handle=SimpleNamespace())
    running._nodes[existing.identifier] = built_existing
    running._node_ids.add(existing.node_id())

    with pytest.raises(NodeIdentifierTaken):
        await running.add_node(
            NodeDefinition(
                identifier="1",
                browse_name="AliasOne",
                data_type="int32",
                identifier_kind="numeric",
            )
        )

    added_def = NodeDefinition(
        identifier="2",
        browse_name="Two",
        data_type="int32",
        identifier_kind="numeric",
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.runtime.instance.add_node",
        AsyncMock(
            return_value=BuiltNode(
                definition=added_def, handle=SimpleNamespace()
            )
        ),
    )
    await running.add_node(added_def)
    assert "ns=2;i=2" in running._node_ids

    monkeypatch.setattr(
        "opcua_server.apps.instance.runtime.instance.delete_node",
        AsyncMock(side_effect=RuntimeError("delete failed")),
    )
    with pytest.raises(RuntimeError, match="delete failed"):
        await running.remove_node("2")
    assert "ns=2;i=2" in running._node_ids

    monkeypatch.setattr(
        "opcua_server.apps.instance.runtime.instance.delete_node",
        AsyncMock(),
    )
    await running.remove_node("2")
    assert "ns=2;i=2" not in running._node_ids

    await running.stop()
    assert running._node_ids == set()

    running._node_ids.add("ns=2;s=stale")
    await running._abort_start(None, is_started=False)
    assert running._node_ids == set()


async def test_mixed_update_reconciles_once_or_skips_when_cold_diff_remains(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证混合节点更新仅在热同步后最多核对一次，残留冷差异时不重复核对。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    instance_id, node_id = uuid4(), uuid4()
    active_def = NodeDefinition(
        identifier="temp",
        browse_name="Orig",
        data_type="double",
        initial_value=0.0,
        is_writable=False,
    )
    running = SimpleNamespace(
        node_definition=lambda _identifier: active_def,
        matches_nodes=lambda _defs: True,
    )
    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            find=lambda _id: running,
            operation_lock=lambda _id: asyncio.Lock(),
        ),
    )
    service = NodeService(
        database=cast(Database, _FakeDb(session)), supervisor=supervisor
    )
    reconcile_mock = AsyncMock()
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.reconcile_node_state",
        reconcile_mock,
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.touch_address_space",
        AsyncMock(),
    )
    monkeypatch.setattr(service, "_guard_property_browse_name", AsyncMock())
    monkeypatch.setattr(
        service._sync, "rewrite_access", AsyncMock(return_value=True)
    )

    instance_restored = SimpleNamespace(
        id=instance_id, has_pending_restart=True
    )
    monkeypatch.setattr(
        service, "_require_instance", AsyncMock(return_value=instance_restored)
    )
    monkeypatch.setattr(
        service,
        "_require_node",
        AsyncMock(
            return_value=_node_row(instance_id, node_id, browse_name="Changed")
        ),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.get",
        AsyncMock(return_value=instance_restored),
    )

    restored_out = await service.update_node(
        instance_id,
        node_id,
        NodeUpdateIn(browse_name="Orig", access_level=3),
    )
    assert restored_out.pending_fields == []
    assert reconcile_mock.await_count == 1

    reconcile_mock.reset_mock()
    instance_still_dirty = SimpleNamespace(
        id=instance_id, has_pending_restart=True
    )
    monkeypatch.setattr(
        service,
        "_require_instance",
        AsyncMock(return_value=instance_still_dirty),
    )
    monkeypatch.setattr(
        service,
        "_require_node",
        AsyncMock(
            return_value=_node_row(instance_id, node_id, browse_name="Orig")
        ),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.get",
        AsyncMock(return_value=instance_still_dirty),
    )

    dirty_out = await service.update_node(
        instance_id,
        node_id,
        NodeUpdateIn(browse_name="Diverged", access_level=3),
    )
    assert dirty_out.pending_fields == ["browse_name"]
    reconcile_mock.assert_not_awaited()

    reconcile_mock.reset_mock()
    monkeypatch.setattr(
        service,
        "_require_node",
        AsyncMock(
            return_value=_node_row(instance_id, node_id, browse_name="Diverged")
        ),
    )
    cold_out = await service.update_node(
        instance_id,
        node_id,
        NodeUpdateIn(browse_name="Orig"),
    )
    assert cold_out.pending_fields == []
    assert reconcile_mock.await_count == 1


async def test_delete_node_returns_none_and_uses_supervisor_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证删除节点无返回值并复用监督器操作锁。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    instance_id, node_id = uuid4(), uuid4()
    lock = asyncio.Lock()
    instance_row = SimpleNamespace(id=instance_id, has_pending_restart=False)
    node_row = SimpleNamespace(id=node_id, identifier="temp")
    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            find=lambda _id: None,
            operation_lock=lambda _id: lock,
        ),
    )
    service = NodeService(
        database=cast(Database, _FakeDb(session)), supervisor=supervisor
    )
    monkeypatch.setattr(
        service, "_require_instance", AsyncMock(return_value=instance_row)
    )
    monkeypatch.setattr(
        service, "_require_node", AsyncMock(return_value=node_row)
    )
    monkeypatch.setattr(service._sync, "deactivate", AsyncMock())
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.node_crud.delete",
        AsyncMock(),
    )
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.touch_address_space",
        AsyncMock(),
    )

    result = await service.delete_node(instance_id, node_id)
    assert result is None


def test_presenter_uses_registry_count_and_excludes_immutable_port() -> None:
    """验证实例视图直接读取会话计数且待重启字段不包含不可变端口。"""
    instance_id = uuid4()
    now = datetime.now(UTC)
    row = Instance(
        id=instance_id,
        name="inst-1",
        description="",
        endpoint_path="/dt",
        port=4841,
        namespace_uri="urn:test",
        security_policies=["NoSecurity"],
        is_anonymous_allowed=True,
        is_autostart=False,
        desired_state="running",
        has_pending_restart=False,
    )
    row.created_at = now
    row.updated_at = now

    registry = SessionRegistry()
    registry.activated("s1", ("127.0.0.1", 12345), "scada")
    registry.activated("s2", ("127.0.0.1", 12346), "mes")

    def _forbid_sessions() -> list[object]:
        """禁止实例视图路径构造并排序完整会话列表。"""
        raise AssertionError("不应调用 running.sessions()")

    spec = InstanceSpec(
        instance_id=instance_id,
        name="inst-1",
        port=4840,
        namespace_uri="urn:test",
        endpoint_path="dt",
        security=SecurityProfile(
            allow_anonymous=True,
            allow_insecure_transport=True,
            secure_policies=(),
        ),
    )
    running = cast(
        RunningInstance,
        SimpleNamespace(
            spec=spec, registry=registry, sessions=_forbid_sessions
        ),
    )

    assert pending_fields_of(row, running) == []
    out = to_instance_out(
        row, running=running, is_running=True, node_count=3, host="127.0.0.1"
    )
    assert out.session_count == 2
    assert out.pending_fields == []

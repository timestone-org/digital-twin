"""OPC UA 服务端幂等保护单元测试（ADR-0063）。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.db import Database
from lib.db.commit import CommitOutcomeUnknown
from lib.errors import Conflict, ValidationFailed
from lib.idempotency import RESULT_TTL_S, IdempotencyStore
from lib.testing import InMemoryCache
from lib.utils.timeutils import utcnow
from opcua_server.apps.instance.api.internal import _write_once as batch_write
from opcua_server.apps.instance.api.nodes import _write_once as node_write
from opcua_server.apps.instance.deps import get_idempotency_key
from opcua_server.apps.instance.errors import (
    InstanceNotFound,
    InstanceNotRunning,
    NodeNotFound,
    NodeNotWritable,
    NodeValueRejected,
)
from opcua_server.apps.instance.models import Node
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.schemas import (
    InstanceCreateIn,
    InstanceOut,
    NodeBatchWriteIn,
    NodeBatchWriteOut,
    NodeCreateIn,
    NodeMutationOut,
    NodeWriteItemIn,
    NodeWriteOut,
    NodeWriteResultOut,
)
from opcua_server.apps.instance.services.instance_service import (
    InstanceService,
)
from opcua_server.apps.instance.services.node_service import NodeService
from opcua_server.apps.instance.services.realtime import RealtimeClient
from opcua_server.container import (
    IDEMPOTENCY_NAMESPACE,
    Container,
    build_container,
)
from opcua_server.settings import Settings


def _fake_container(
    *,
    write_many: AsyncMock | None = None,
    write_value: AsyncMock | None = None,
) -> Container:
    """构造带内存幂等存储与写值替身的容器。Args: write_many, write_value。"""
    cache = InMemoryCache()
    return cast(
        Container,
        SimpleNamespace(
            idempotency=IdempotencyStore.for_database_writes(
                cache, IDEMPOTENCY_NAMESPACE
            ),
            node_batch=SimpleNamespace(
                write_many=write_many or AsyncMock(),
            ),
            nodes=SimpleNamespace(
                write_value=write_value or AsyncMock(),
            ),
        ),
    )


def _operator() -> CallerContext:
    """构造测试用操作员调用上下文。"""
    return CallerContext(
        user_id=uuid4(),
        username="op",
        role="operator",
        permissions=frozenset(),
    )


def test_build_container_uses_database_write_idempotency_window(
    settings: Settings,
) -> None:
    """验证容器装配的幂等存储采用库写查重窗口。Args: settings。"""
    container = build_container(settings)
    assert container.idempotency.namespace == IDEMPOTENCY_NAMESPACE
    assert container.idempotency.claim_ttl_s == RESULT_TTL_S


async def test_batch_write_isolates_idempotency_key_per_instance() -> None:
    """内部批量写值按实例隔离幂等键，复用同一键不会跳过第二个实例。"""
    inst_a, inst_b = uuid4(), uuid4()
    node_a, node_b = uuid4(), uuid4()
    executed: list[UUID] = []

    async def _write_many(
        instance_id: UUID, items: list[NodeWriteItemIn]
    ) -> NodeBatchWriteOut:
        """记录调用实例并返回成功写值结果。Args: instance_id, items。"""
        executed.append(instance_id)
        return NodeBatchWriteOut(
            instance_id=instance_id,
            written_count=len(items),
            items=[
                NodeWriteResultOut(
                    id=item.id, is_written=True, value=item.value
                )
                for item in items
            ],
        )

    container = _fake_container(write_many=AsyncMock(side_effect=_write_many))
    first = await batch_write(
        container,
        "shared-tick-key",
        NodeBatchWriteIn(
            instance_id=inst_a,
            items=[NodeWriteItemIn(id=node_a, value=1.0)],
        ),
    )
    second = await batch_write(
        container,
        "shared-tick-key",
        NodeBatchWriteIn(
            instance_id=inst_b,
            items=[NodeWriteItemIn(id=node_b, value=2.0)],
        ),
    )
    assert first.instance_id == inst_a
    assert second.instance_id == inst_b
    assert executed == [inst_a, inst_b]


async def test_batch_write_retains_claim_after_unexpected_failure() -> None:
    """批量写值出现未确认异常后保留占位，重放返回 409 而不是重复写入。"""
    instance_id, node_id = uuid4(), uuid4()
    write_many = AsyncMock(side_effect=RuntimeError("mid-batch boom"))
    container = _fake_container(write_many=write_many)
    payload = NodeBatchWriteIn(
        instance_id=instance_id,
        items=[NodeWriteItemIn(id=node_id, value="K11")],
    )
    with pytest.raises(RuntimeError, match="mid-batch boom"):
        await batch_write(container, "tick-unconfirmed", payload)
    with pytest.raises(Conflict, match="结果未确认"):
        await batch_write(container, "tick-unconfirmed", payload)
    assert write_many.await_count == 1


@pytest.mark.parametrize(
    "error",
    [
        InstanceNotFound("实例不存在"),
        InstanceNotRunning("实例未运行"),
    ],
)
async def test_batch_write_releases_claim_on_pre_write_rejection(
    error: Exception,
) -> None:
    """验证写值前明确拒绝的异常允许同键重试。Args: error。"""
    instance_id, node_id = uuid4(), uuid4()
    ok_result = NodeBatchWriteOut(
        instance_id=instance_id,
        written_count=1,
        items=[NodeWriteResultOut(id=node_id, is_written=True, value=1)],
    )
    write_many = AsyncMock(side_effect=[error, ok_result])
    container = _fake_container(write_many=write_many)
    payload = NodeBatchWriteIn(
        instance_id=instance_id,
        items=[NodeWriteItemIn(id=node_id, value=1)],
    )
    with pytest.raises(type(error)):
        await batch_write(container, "tick-rejected", payload)
    retried = await batch_write(container, "tick-rejected", payload)
    assert retried == ok_result
    assert write_many.await_count == 2


async def test_node_write_retains_claim_on_unexpected_error() -> None:
    """单点写值发生未确认异常或取消时保留 24h 占位，避免重复下发。"""
    operator = _operator()
    target = (uuid4(), uuid4())
    write_value = AsyncMock(side_effect=RuntimeError("asyncua write failed"))
    container = _fake_container(write_value=write_value)

    with pytest.raises(RuntimeError, match="asyncua write failed"):
        await node_write(container, operator, "k-err", target, 42.0)
    with pytest.raises(Conflict, match="结果未确认"):
        await node_write(container, operator, "k-err", target, 42.0)
    assert write_value.await_count == 1

    cancel_write = AsyncMock(side_effect=asyncio.CancelledError())
    cancel_container = _fake_container(write_value=cancel_write)
    with pytest.raises(asyncio.CancelledError):
        await node_write(cancel_container, operator, "k-cancel", target, 42.0)
    with pytest.raises(Conflict, match="结果未确认"):
        await node_write(cancel_container, operator, "k-cancel", target, 42.0)
    assert cancel_write.await_count == 1


@pytest.mark.parametrize(
    "error",
    [
        InstanceNotFound("实例不存在"),
        InstanceNotRunning("实例未运行"),
        NodeNotFound("节点不存在"),
        NodeNotWritable("节点不可写"),
        NodeValueRejected("值不合法"),
    ],
)
async def test_node_write_releases_claim_on_confirmed_pre_write_rejection(
    error: Exception,
) -> None:
    """验证写值前明确被拒的领域异常会释放占位并允许重试。Args: error。"""
    operator = _operator()
    target = (uuid4(), uuid4())
    ok_result = NodeWriteOut(
        identifier="Temp01", node_id="ns=2;s=Temp01", value=12.5
    )
    write_value = AsyncMock(side_effect=[error, ok_result])
    container = _fake_container(write_value=write_value)

    with pytest.raises(type(error)):
        await node_write(container, operator, "k-pre", target, 12.5)
    retried = await node_write(container, operator, "k-pre", target, 12.5)
    assert retried == ok_result
    assert write_value.await_count == 2


async def test_commit_outcome_unknown_retains_database_write_claim(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证提交应答丢失时抛出未知结果异常并保留占位。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    session.commit.side_effect = TimeoutError("commit ack lost")

    class _FakeDb:
        """提供异常回滚的模拟数据库上下文。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            """产出模拟会话并在异常时回滚。"""
            try:
                yield session
            except Exception:
                await session.rollback()
                raise

    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            max_instances=10,
            port_pool=lambda: (48400,),
            find=lambda _id: None,
        ),
    )
    realtime = cast(RealtimeClient, SimpleNamespace(declare=AsyncMock()))
    service = InstanceService(
        database=cast(Database, _FakeDb()),
        supervisor=supervisor,
        advertised_host="127.0.0.1",
        realtime=realtime,
    )
    monkeypatch.setattr(service, "_guard_capacity", AsyncMock())
    monkeypatch.setattr(service, "_resolve_port", AsyncMock(return_value=48400))

    cache = InMemoryCache()
    store = IdempotencyStore.for_database_writes(cache, IDEMPOTENCY_NAMESPACE)
    caller = uuid4()
    payload = InstanceCreateIn(
        name="commit-unknown",
        namespace_uri="urn:test:commit-unknown",
        security_policies=["NoSecurity"],
    )

    with pytest.raises(CommitOutcomeUnknown):
        await store.run_once(
            endpoint="create_instance",
            key="create-k1",
            caller=caller,
            model=InstanceOut,
            action=lambda: service.create_instance(payload),
        )
    with pytest.raises(Conflict, match="结果未确认"):
        await store.run_once(
            endpoint="create_instance",
            key="create-k1",
            caller=caller,
            model=InstanceOut,
            action=lambda: service.create_instance(payload),
        )


async def test_create_node_commit_outcome_unknown_retains_claim(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证建节点提交应答丢失时保留占位且不激活节点。Args: monkeypatch。"""
    session = AsyncMock(spec=AsyncSession)
    session.commit.side_effect = TimeoutError("node commit ack lost")

    async def _refresh(row: Node) -> None:
        """填充模拟刷新后的节点标识与时间戳。Args: row。"""
        now = utcnow()
        row.id = uuid4()
        row.created_at = now
        row.updated_at = now

    session.refresh.side_effect = _refresh

    class _FakeDb:
        """提供异常回滚的模拟数据库上下文。"""

        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            """产出模拟会话并在异常时回滚。"""
            try:
                yield session
            except Exception:
                await session.rollback()
                raise

    supervisor = cast(
        InstanceSupervisor,
        SimpleNamespace(
            find=lambda _id: None,
            operation_lock=lambda _id: asyncio.Lock(),
        ),
    )
    service = NodeService(
        database=cast(Database, _FakeDb()), supervisor=supervisor
    )
    monkeypatch.setattr(service, "_require_instance", AsyncMock())
    monkeypatch.setattr(service, "_guard_identifier", AsyncMock())
    monkeypatch.setattr(service, "_guard_property_browse_name", AsyncMock())
    monkeypatch.setattr(
        service, "_parent_identifier", AsyncMock(return_value=None)
    )
    activate = AsyncMock()
    monkeypatch.setattr(service._sync, "activate", activate)
    monkeypatch.setattr(
        "opcua_server.apps.instance.services.node_service.instance_crud.touch_address_space",
        AsyncMock(),
    )

    instance_id = uuid4()
    payload = NodeCreateIn(
        identifier="TempCommit",
        browse_name="TempCommit",
        data_type="double",
    )
    cache = InMemoryCache()
    store = IdempotencyStore.for_database_writes(cache, IDEMPOTENCY_NAMESPACE)
    caller = uuid4()

    with pytest.raises(CommitOutcomeUnknown):
        await store.run_once(
            endpoint=f"create_node:{instance_id}",
            key="node-k1",
            caller=caller,
            model=NodeMutationOut,
            action=lambda: service.create_node(instance_id, payload),
        )
    with pytest.raises(Conflict, match="结果未确认"):
        await store.run_once(
            endpoint=f"create_node:{instance_id}",
            key="node-k1",
            caller=caller,
            model=NodeMutationOut,
            action=lambda: service.create_node(instance_id, payload),
        )
    assert activate.await_count == 0


async def test_get_idempotency_key_passes_raw_header_to_run_once() -> None:
    """验证幂等键依赖仅透传原始头并由幂等存储统一校验非法键。"""
    assert get_idempotency_key(None) is None
    assert get_idempotency_key("  key-1  ") == "  key-1  "
    assert get_idempotency_key("   ") == "   "

    container = _fake_container(
        write_value=AsyncMock(
            return_value=NodeWriteOut(
                identifier="Temp01", node_id="ns=2;s=Temp01", value=1.0
            )
        )
    )
    operator = _operator()
    target = (uuid4(), uuid4())
    with pytest.raises(ValidationFailed, match="Idempotency-Key"):
        await node_write(
            container, operator, get_idempotency_key("   "), target, 1.0
        )
    with pytest.raises(ValidationFailed, match="Idempotency-Key"):
        await node_write(
            container, operator, get_idempotency_key("bad\x00key"), target, 1.0
        )

"""节点值 JSON 安全化与同级 property BrowseName 唯一性单元测试。"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from lib.errors import Conflict
from lib.web import ApiResponse
from opcua_server.apps.instance.runtime.datatypes import json_safe_value
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.schemas import (
    NodeCreateIn,
    NodeUpdateIn,
    NodeValueOut,
    NodeWriteItemIn,
)
from opcua_server.apps.instance.services.node_batch import NodeBatchService
from opcua_server.apps.instance.services.node_service import NodeService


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
    """管理面读取上位机写入的非 UTF-8 byte_string 返回可 JSON 序列化的响应。"""
    session = AsyncMock(spec=AsyncSession)

    class _FakeDb:
        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            yield session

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
        database=cast(Database, _FakeDb()), supervisor=supervisor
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
    """批量写值返回 byte_string 时转换为文本，避免 JSON 序列化失败。"""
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
    """同级 property BrowseName 重复在新建与更新时均返回 409。"""
    session = AsyncMock(spec=AsyncSession)

    class _FakeDb:
        @asynccontextmanager
        async def session(self) -> AsyncIterator[AsyncSession]:
            yield session

    supervisor = cast(
        InstanceSupervisor, SimpleNamespace(find=lambda _id: None)
    )
    service = NodeService(
        database=cast(Database, _FakeDb()), supervisor=supervisor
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

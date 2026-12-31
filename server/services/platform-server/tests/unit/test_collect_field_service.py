"""采集现场浏览服务的协议守卫与 OPC UA 透传契约。"""

import pytest

from platform_server.apps.collect.errors import BrowseUnsupported
from platform_server.apps.collect.schemas import BrowseIn
from platform_server.apps.collect.services import field_service
from platform_server.apps.collect.services.command_bus import CommandBus
from unit.collect_fakes import (
    ACTION_BROWSE,
    ACTION_BROWSE_SUBTREE,
    FakeCommandTransport,
)
from unit.collect_sqlite_fakes import make_collect_source, open_collect_sqlite


def _bus(transport: FakeCommandTransport) -> CommandBus:
    """使用进程内传输假件构造命令总线。Args: transport。"""
    return CommandBus(
        transport=transport,
        browse_timeout_s=5.0,
        command_timeout_s=5.0,
        subtree_timeout_s=10.0,
    )


@pytest.mark.parametrize(
    ("protocol", "expected_message"),
    [
        ("modbus_tcp", "Modbus TCP 没有可浏览的地址空间"),
        ("s7", "西门子 S7 协议不支持在线浏览地址空间"),
        ("http", "HTTP 点位使用 JSON Pointer，不提供地址空间浏览"),
    ],
    ids=["modbus_tcp", "s7", "http"],
)
async def test_browse_and_subtree_reject_non_browsable_protocols_verbatim(
    protocol: str,
    expected_message: str,
) -> None:
    """验证非 OPC UA 协议在进入命令总线前被浏览守卫按原口径拒绝。

    Args: protocol, expected_message。
    """
    sessions = await open_collect_sqlite()
    transport = FakeCommandTransport()
    try:
        async with sessions.session() as session:
            source = make_collect_source(
                code=f"src-{protocol}",
                name=f"测试-{protocol}",
                protocol=protocol,
            )
            session.add(source)
            await session.flush()
            source_id = source.id

        async with sessions.session() as session:
            with pytest.raises(BrowseUnsupported) as browse_err:
                await field_service.browse_source(
                    session,
                    bus=_bus(transport),
                    source_id=source_id,
                    request=BrowseIn(parent=None),
                )
            assert browse_err.value.code == 41112
            assert browse_err.value.http_status == 400
            assert str(browse_err.value) == expected_message

        async with sessions.session() as session:
            with pytest.raises(BrowseUnsupported) as subtree_err:
                await field_service.browse_subtree(
                    session,
                    bus=_bus(transport),
                    source_id=source_id,
                    parent=None,
                )
            assert subtree_err.value.code == 41112
            assert subtree_err.value.http_status == 400
            assert str(subtree_err.value) == expected_message

        assert transport.sent == []
    finally:
        await sessions.dispose()


async def test_opcua_source_passes_browse_guard_and_maps_outcomes() -> None:
    """验证 OPC UA 数据源通过浏览守卫并正确映射分页浏览与子树结果。"""
    sessions = await open_collect_sqlite()
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE: {
                "status": "ok",
                "data": {
                    "items": [
                        {
                            "address": "ns=2;s=Temp1",
                            "name": "回风温度",
                            "has_children": False,
                            "is_variable": True,
                            "data_type": "float",
                        }
                    ],
                    "continuation_token": "cursor-1",
                },
            },
            ACTION_BROWSE_SUBTREE: {
                "status": "ok",
                "data": {
                    "items": [
                        {
                            "parent": "ns=2;s=Root",
                            "address": "ns=2;s=Temp1",
                            "name": "回风温度",
                            "has_children": False,
                            "is_variable": True,
                            "data_type": "float",
                        }
                    ],
                    "is_truncated": False,
                },
            },
        }
    )
    try:
        async with sessions.session() as session:
            source = make_collect_source(
                code="opc-browse",
                name="OPC UA 浏览源",
                protocol="opcua",
            )
            session.add(source)
            await session.flush()
            source_id = source.id

        async with sessions.session() as session:
            browse_out = await field_service.browse_source(
                session,
                bus=_bus(transport),
                source_id=source_id,
                request=BrowseIn.model_validate({"limit": 10}),
            )
        assert browse_out.continuation_token == "cursor-1"
        assert browse_out.has_more is True
        assert [item.address for item in browse_out.items] == ["ns=2;s=Temp1"]

        async with sessions.session() as session:
            subtree_out = await field_service.browse_subtree(
                session,
                bus=_bus(transport),
                source_id=source_id,
                parent="ns=2;s=Root",
            )
        assert subtree_out.is_truncated is False
        assert [(item.parent, item.address) for item in subtree_out.items] == [
            ("ns=2;s=Root", "ns=2;s=Temp1")
        ]
    finally:
        await sessions.dispose()

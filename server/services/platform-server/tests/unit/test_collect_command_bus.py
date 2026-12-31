"""验证命令总线发起端的信封契约、超时处置与失败原因映射。"""

import uuid

import pytest

from platform_server.apps.collect.errors import (
    BrowseUnsupported,
    CollectorUnreachable,
    CollectorWriteUnconfirmed,
    CommandFailed,
    SourceOffline,
    WriteUnsupported,
)
from platform_server.apps.collect.services.command_bus import CommandBus
from unit.collect_fakes import (
    ACTION_BROWSE,
    ACTION_BROWSE_SUBTREE,
    ACTION_READ,
    ACTION_VALIDATE,
    ACTION_WRITE,
    FakeCommandTransport,
    unreachable_transport,
)

SOURCE_ID = uuid.UUID("0192f0c0-0000-7000-8000-0000000000a1")  # 测试数据源 ID
BROWSE_TIMEOUT_S = 10.0  # 目录浏览超时秒数
COMMAND_TIMEOUT_S = 5.0  # 普通命令超时秒数
SUBTREE_TIMEOUT_S = 15.0  # 子树遍历超时秒数


def build_bus(transport: FakeCommandTransport) -> CommandBus:
    """按固定预算装一条总线。

    Args: transport。
    """
    return CommandBus(
        transport=transport,
        browse_timeout_s=BROWSE_TIMEOUT_S,
        command_timeout_s=COMMAND_TIMEOUT_S,
        subtree_timeout_s=SUBTREE_TIMEOUT_S,
    )


async def test_every_envelope_carries_a_traceparent() -> None:
    """验证下发命令信封携带合法 traceparent。"""
    transport = FakeCommandTransport(
        replies={ACTION_BROWSE: {"status": "ok", "data": {"items": []}}}
    )
    await build_bus(transport).browse(SOURCE_ID, None)
    envelope = transport.envelopes_of(ACTION_BROWSE)[0]
    traceparent = envelope["traceparent"]
    assert isinstance(traceparent, str)
    assert traceparent.startswith("00-")
    assert traceparent.endswith("-01")
    assert len(traceparent.split("-")) == 4


async def test_the_envelope_names_the_action_and_the_source() -> None:
    """验证写命令信封包含动作名、数据源与点位值。"""
    transport = FakeCommandTransport(
        replies={ACTION_WRITE: {"status": "ok", "data": {}}}
    )
    await build_bus(transport).write(SOURCE_ID, "outlet_temp", 21.5)
    envelope = transport.envelopes_of(ACTION_WRITE)[0]
    assert envelope["action"] == "write"
    assert envelope["source_id"] == str(SOURCE_ID)
    assert envelope["point_code"] == "outlet_temp"
    assert envelope["value"] == 21.5


async def test_the_envelope_carries_an_absolute_deadline() -> None:
    """验证命令信封携带绝对毫秒截止时间。"""
    transport = FakeCommandTransport(
        replies={ACTION_BROWSE: {"status": "ok", "data": {"items": []}}}
    )
    await build_bus(transport).browse(SOURCE_ID, "ns=2;s=Root")
    envelope = transport.envelopes_of(ACTION_BROWSE)[0]
    deadline_ms = envelope["deadline_ms"]
    assert isinstance(deadline_ms, int)
    assert deadline_ms > 1_700_000_000_000


async def test_a_missing_reply_is_reported_as_unreachable() -> None:
    """验证无应答时抛出采集端不可达异常。"""
    bus = build_bus(FakeCommandTransport())
    with pytest.raises(CollectorUnreachable):
        await bus.browse(SOURCE_ID, None)


async def test_an_unreachable_bus_is_not_marked_retryable() -> None:
    """验证总线不可达时写命令异常标记为不可重试。"""
    bus = build_bus(unreachable_transport())
    with pytest.raises(CollectorUnreachable) as raised:
        await bus.write(SOURCE_ID, "outlet_temp", 1)
    assert raised.value.is_retryable is False


async def test_browse_translates_unsupported_into_its_own_code() -> None:
    """验证不支持浏览时映射为专属错误码。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE: {"status": "error", "reason": "browse_unsupported"}
        }
    )
    with pytest.raises(BrowseUnsupported) as raised:
        await build_bus(transport).browse(SOURCE_ID, None)
    assert raised.value.code == 41112


async def test_browse_translates_offline_into_a_conflict() -> None:
    """验证数据源离线浏览时映射为 409 冲突。"""
    transport = FakeCommandTransport(
        replies={ACTION_BROWSE: {"status": "error", "reason": "source_offline"}}
    )
    with pytest.raises(SourceOffline) as raised:
        await build_bus(transport).browse(SOURCE_ID, None)
    assert raised.value.http_status == 409


async def test_an_unknown_browse_failure_falls_back_to_command_failed() -> None:
    """验证未知浏览失败原因回退为通用命令失败异常。"""
    transport = FakeCommandTransport(
        replies={ACTION_BROWSE: {"status": "error", "reason": "driver_failed"}}
    )
    with pytest.raises(CommandFailed):
        await build_bus(transport).browse(SOURCE_ID, None)


async def test_write_translates_unsupported_into_its_own_code() -> None:
    """验证不支持写入时映射为专属错误码。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_WRITE: {"status": "error", "reason": "write_unsupported"}
        }
    )
    with pytest.raises(WriteUnsupported) as raised:
        await build_bus(transport).write(SOURCE_ID, "setpoint", 1)
    assert raised.value.code == 41113


async def test_browse_maps_every_field_of_an_entry() -> None:
    """验证浏览结果完整映射节点条目各字段。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE: {
                "status": "ok",
                "data": {
                    "items": [
                        {
                            "address": "ns=2;s=Temp1",
                            "name": "出口温度",
                            "has_children": False,
                            "is_variable": True,
                        }
                    ]
                },
            }
        }
    )
    entries = (await build_bus(transport).browse(SOURCE_ID, None)).entries
    assert len(entries) == 1
    assert entries[0].address == "ns=2;s=Temp1"
    assert entries[0].name == "出口温度"
    assert entries[0].has_children is False
    assert entries[0].is_variable is True


@pytest.mark.parametrize(
    ("wire", "expected"),
    [
        ("string", "string"),
        ("bool", "bool"),
        (None, None),
        ("decimal", None),
        (11, None),
    ],
    ids=["string", "bool", "null", "unknown-word", "not-a-word"],
)
async def test_the_value_type_comes_through_and_unknowns_become_none(
    wire: object, expected: str | None
) -> None:
    """验证已知数据类型原样透传且未知值归一化为空。

    Args: wire, expected。
    """
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE: {
                "status": "ok",
                "data": {
                    "items": [
                        {
                            "address": "ns=2;s=Note",
                            "name": "Note",
                            "has_children": False,
                            "is_variable": True,
                            "data_type": wire,
                        }
                    ]
                },
            }
        }
    )
    entries = (await build_bus(transport).browse(SOURCE_ID, None)).entries
    assert entries[0].data_type == expected


async def test_an_item_without_a_value_type_reads_as_unknown() -> None:
    """验证缺少数据类型字段的节点读取为空。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE: {
                "status": "ok",
                "data": {"items": [{"address": "ns=2;s=A"}]},
            }
        }
    )
    entries = (await build_bus(transport).browse(SOURCE_ID, None)).entries
    assert entries[0].data_type is None


async def test_a_malformed_browse_item_is_dropped() -> None:
    """验证格式非法的浏览节点条目会被过滤丢弃。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE: {
                "status": "ok",
                "data": {"items": ["不是对象", {"address": "ns=2;s=A"}]},
            }
        }
    )
    entries = (await build_bus(transport).browse(SOURCE_ID, None)).entries
    assert len(entries) == 1
    assert entries[0].address == "ns=2;s=A"


async def test_browse_gives_an_empty_list_when_data_has_no_items() -> None:
    """验证应答缺少节点列表时返回空元组。"""
    transport = FakeCommandTransport(
        replies={ACTION_BROWSE: {"status": "ok", "data": {}}}
    )
    assert (await build_bus(transport).browse(SOURCE_ID, None)).entries == ()


async def test_probe_returns_none_when_the_source_answers() -> None:
    """验证探测收到正常应答时返回空。"""
    transport = FakeCommandTransport(
        replies={ACTION_READ: {"status": "ok", "data": {"samples": []}}}
    )
    assert await build_bus(transport).probe(SOURCE_ID) is None
    assert transport.budgets == [COMMAND_TIMEOUT_S]


async def test_probe_can_override_the_default_transport_budget() -> None:
    """验证探测支持覆盖默认超时预算。"""
    transport = FakeCommandTransport(
        replies={ACTION_READ: {"status": "ok", "data": {"samples": []}}}
    )
    assert await build_bus(transport).probe(SOURCE_ID, timeout_s=11.0) is None
    assert transport.budgets == [11.0]


async def test_probe_returns_the_reason_when_the_source_is_offline() -> None:
    """验证数据源离线时探测返回失败原因。"""
    transport = FakeCommandTransport(
        replies={ACTION_READ: {"status": "error", "reason": "source_offline"}}
    )
    assert await build_bus(transport).probe(SOURCE_ID) == "source_offline"


async def test_a_reply_without_a_status_is_not_treated_as_success() -> None:
    """验证缺少状态字段的探测应答按畸形应答处理。"""
    transport = FakeCommandTransport(replies={ACTION_READ: {"data": {}}})
    assert await build_bus(transport).probe(SOURCE_ID) == "malformed_reply"


async def test_verifying_no_addresses_skips_the_round_trip() -> None:
    """验证空寻址串列表跳过下游往返请求。"""
    transport = FakeCommandTransport()
    result = await build_bus(transport).verify_addresses(SOURCE_ID, [])
    assert result.verdicts == ()
    assert result.reason is None
    assert transport.sent == []


async def test_an_unknown_action_yields_no_verdict_rather_than_a_pass() -> None:
    """验证下游不支持校验动作时返回原因且不产生结论。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_VALIDATE: {"status": "error", "reason": "unknown_action"}
        }
    )
    result = await build_bus(transport).verify_addresses(
        SOURCE_ID, ["ns=2;s=Temp1"]
    )
    assert result.verdicts == ()
    assert result.reason == "unknown_action"


async def test_verdicts_carry_the_validity_and_the_detail() -> None:
    """验证地址校验结论保留有效性与详情说明。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_VALIDATE: {
                "status": "ok",
                "data": {
                    "results": [
                        {
                            "address": "ns=2;s=Temp1",
                            "is_valid": False,
                            "detail": "BadNodeIdUnknown",
                        }
                    ]
                },
            }
        }
    )
    result = await build_bus(transport).verify_addresses(
        SOURCE_ID, ["ns=2;s=Temp1"]
    )
    assert result.reason is None
    assert result.verdicts[0].address == "ns=2;s=Temp1"
    assert result.verdicts[0].is_valid is False
    assert result.verdicts[0].detail == "BadNodeIdUnknown"


async def test_a_verdict_without_a_detail_keeps_it_null() -> None:
    """验证校验结论缺少详情字段时保持为空。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_VALIDATE: {
                "status": "ok",
                "data": {
                    "results": [{"address": "ns=2;s=A", "is_valid": True}]
                },
            }
        }
    )
    result = await build_bus(transport).verify_addresses(
        SOURCE_ID, ["ns=2;s=A"]
    )
    assert result.reason is None
    assert result.verdicts[0].detail is None


async def test_write_translates_offline_into_a_conflict() -> None:
    """验证数据源离线写入时映射为 409 冲突。"""
    transport = FakeCommandTransport(
        replies={ACTION_WRITE: {"status": "error", "reason": "source_offline"}}
    )
    with pytest.raises(SourceOffline) as raised:
        await build_bus(transport).write(SOURCE_ID, "setpoint", 1)
    assert raised.value.http_status == 409


async def test_a_legacy_write_failure_has_an_unconfirmed_outcome() -> None:
    """验证写命令驱动失败时映射为 503 结果未确认异常。"""
    transport = FakeCommandTransport(
        replies={ACTION_WRITE: {"status": "error", "reason": "driver_failed"}}
    )
    with pytest.raises(CollectorWriteUnconfirmed) as raised:
        await build_bus(transport).write(SOURCE_ID, "setpoint", 1)
    assert raised.value.http_status == 503


async def test_browsing_gets_the_wider_budget() -> None:
    """验证目录浏览使用独立的浏览超时预算。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE: {"status": "ok", "data": {"items": []}},
            ACTION_WRITE: {"status": "ok", "data": {}},
        }
    )
    bus = build_bus(transport)
    await bus.browse(SOURCE_ID, None)
    await bus.write(SOURCE_ID, "setpoint", 1)
    assert transport.budgets == [BROWSE_TIMEOUT_S, COMMAND_TIMEOUT_S]


async def test_walking_a_subtree_gets_a_budget_of_its_own() -> None:
    """验证子树遍历使用独立的子树超时预算。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE_SUBTREE: {
                "status": "ok",
                "data": {"items": [], "is_truncated": False},
            }
        }
    )
    await build_bus(transport).browse_subtree(SOURCE_ID, "ns=2;s=Ch")
    assert transport.budgets == [SUBTREE_TIMEOUT_S]


async def test_a_subtree_entry_remembers_who_it_hangs_under() -> None:
    """验证子树条目保留父节点地址与截断标记。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE_SUBTREE: {
                "status": "ok",
                "data": {
                    "items": [
                        {
                            "parent": "ns=2;s=Ch",
                            "address": "ns=2;s=Ch.Temp",
                            "name": "出口温度",
                            "has_children": False,
                            "is_variable": True,
                        }
                    ],
                    "is_truncated": True,
                },
            }
        }
    )
    outcome = await build_bus(transport).browse_subtree(SOURCE_ID, "ns=2;s=Ch")
    assert outcome.entries[0].parent == "ns=2;s=Ch"
    assert outcome.entries[0].entry.address == "ns=2;s=Ch.Temp"
    assert outcome.is_truncated is True


async def test_a_subtree_item_without_a_parent_hangs_on_the_root() -> None:
    """验证缺少父节点的子树条目归一化为挂载在根节点。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE_SUBTREE: {
                "status": "ok",
                "data": {
                    "items": [
                        {
                            "address": "ns=2;s=Ch",
                            "name": "通道",
                            "has_children": True,
                            "is_variable": False,
                        }
                    ]
                },
            }
        }
    )
    outcome = await build_bus(transport).browse_subtree(SOURCE_ID, None)
    assert outcome.entries[0].parent is None
    assert outcome.is_truncated is False


async def test_an_old_collector_reads_as_a_version_gap_not_a_device_fault() -> (
    None
):
    """验证采集端不支持子树遍历时提示版本不一致。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE_SUBTREE: {
                "status": "error",
                "reason": "unknown_action",
            }
        }
    )
    with pytest.raises(CommandFailed) as raised:
        await build_bus(transport).browse_subtree(SOURCE_ID, "ns=2;s=Ch")
    assert "升到同版本" in str(raised.value)


async def test_a_subtree_on_an_offline_source_reads_the_same_as_browse() -> (
    None
):
    """验证数据源离线遍历子树时同样映射为离线冲突。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_BROWSE_SUBTREE: {
                "status": "error",
                "reason": "source_offline",
            }
        }
    )
    with pytest.raises(SourceOffline):
        await build_bus(transport).browse_subtree(SOURCE_ID, "ns=2;s=Ch")

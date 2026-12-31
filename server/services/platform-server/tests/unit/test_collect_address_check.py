"""验证寻址串校验的三档结论与拒绝报错契约。"""

import uuid

import pytest

from platform_server.apps.collect.errors import PointInvalid
from platform_server.apps.collect.schemas import (
    CHECK_PASSED,
    CHECK_REJECTED,
    CHECK_UNVERIFIED,
    AddressCheckOut,
)
from platform_server.apps.collect.services.address_check import (
    check_addresses,
    raise_if_rejected,
)
from platform_server.apps.collect.services.command_bus import CommandBus
from unit.collect_fakes import (
    ACTION_VALIDATE,
    FakeCommandTransport,
    unreachable_transport,
)

SOURCE_ID = uuid.UUID("0192f0c0-0000-7000-8000-0000000000b1")  # 测试数据源 ID


def build_bus(transport: FakeCommandTransport) -> CommandBus:
    """按固定预算装一条总线。

    Args: transport。
    """
    return CommandBus(
        transport=transport,
        browse_timeout_s=10.0,
        command_timeout_s=5.0,
        subtree_timeout_s=15.0,
    )


async def test_no_reply_marks_every_address_unverified() -> None:
    """验证无应答时所有寻址串均标记为未核验。"""
    checks = await check_addresses(
        build_bus(FakeCommandTransport()),
        source_id=SOURCE_ID,
        addresses=["ns=2;s=A", "ns=2;s=B"],
    )
    assert [item.status for item in checks] == [
        CHECK_UNVERIFIED,
        CHECK_UNVERIFIED,
    ]
    assert checks[0].detail is not None
    assert "未答复" in checks[0].detail


@pytest.mark.parametrize(
    ("reason", "message"),
    [
        ("unknown_action", "采集侧暂不支持寻址串校验"),
        ("source_offline", "数据源当前没有活会话"),
        ("driver_failed", "采集侧未返回有效的校验结论"),
    ],
)
async def test_an_error_reply_reports_the_reason_without_passing(
    reason: str, message: str
) -> None:
    """验证错误应答返回对应原因且不会判定为通过。

    Args: reason, message。
    """
    transport = FakeCommandTransport(
        replies={ACTION_VALIDATE: {"status": "error", "reason": reason}}
    )
    [check] = await check_addresses(
        build_bus(transport), source_id=SOURCE_ID, addresses=["ns=2;s=A"]
    )
    assert check.status == CHECK_UNVERIFIED
    assert check.detail is not None
    assert message in check.detail


async def test_transport_failure_reports_an_unavailable_bus() -> None:
    """验证传输失败时标记未核验并提示总线不可用。"""
    [check] = await check_addresses(
        build_bus(unreachable_transport()),
        source_id=SOURCE_ID,
        addresses=["ns=2;s=A"],
    )
    assert check.status == CHECK_UNVERIFIED
    assert check.detail is not None
    assert "暂时联系不上" in check.detail


async def test_a_valid_verdict_becomes_passed() -> None:
    """验证有效校验结论映射为通过状态。"""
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
    checks = await check_addresses(
        build_bus(transport), source_id=SOURCE_ID, addresses=["ns=2;s=A"]
    )
    assert checks[0].status == CHECK_PASSED


async def test_an_invalid_verdict_becomes_rejected() -> None:
    """验证无效校验结论映射为拒绝状态并保留详情。"""
    transport = FakeCommandTransport(
        replies={
            ACTION_VALIDATE: {
                "status": "ok",
                "data": {
                    "results": [
                        {
                            "address": "ns=2;s=A",
                            "is_valid": False,
                            "detail": "BadNodeIdUnknown",
                        }
                    ]
                },
            }
        }
    )
    checks = await check_addresses(
        build_bus(transport), source_id=SOURCE_ID, addresses=["ns=2;s=A"]
    )
    assert checks[0].status == CHECK_REJECTED
    assert checks[0].detail == "BadNodeIdUnknown"


async def test_an_address_the_reply_never_mentions_stays_unverified() -> None:
    """验证应答中未提及的寻址串保持未核验状态。"""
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
    checks = await check_addresses(
        build_bus(transport),
        source_id=SOURCE_ID,
        addresses=["ns=2;s=A", "ns=2;s=B"],
    )
    assert checks[1].address == "ns=2;s=B"
    assert checks[1].status == CHECK_UNVERIFIED


async def test_a_repeated_address_is_asked_about_only_once() -> None:
    """验证重复寻址串仅下发一次校验请求。"""
    transport = FakeCommandTransport(
        replies={ACTION_VALIDATE: {"status": "ok", "data": {"results": []}}}
    )
    checks = await check_addresses(
        build_bus(transport),
        source_id=SOURCE_ID,
        addresses=["ns=2;s=A", "ns=2;s=A"],
    )
    assert len(checks) == 1
    assert transport.envelopes_of("validate")[0]["addresses"] == ["ns=2;s=A"]


def test_rejections_point_at_the_field_that_carried_them() -> None:
    """验证拒绝错误定位到对应的请求字段路径。"""
    checks = [
        AddressCheckOut(
            address="ns=2;s=A", status=CHECK_REJECTED, detail="现场不认识"
        )
    ]
    with pytest.raises(PointInvalid) as raised:
        raise_if_rejected(checks, field_of={"ns=2;s=A": "items[3].address"})
    assert raised.value.details[0].field == "items[3].address"
    assert raised.value.details[0].code == "address_rejected"
    assert raised.value.details[0].message == "现场不认识"


def test_a_rejection_without_a_mapped_field_falls_back_to_address() -> None:
    """验证缺少字段映射时拒绝错误回退到 address 字段。"""
    checks = [
        AddressCheckOut(address="ns=2;s=A", status=CHECK_REJECTED, detail=None)
    ]
    with pytest.raises(PointInvalid) as raised:
        raise_if_rejected(checks, field_of={})
    assert raised.value.details[0].field == "address"
    assert raised.value.details[0].message == "现场不认识这个寻址串"


def test_unverified_checks_do_not_block_the_save() -> None:
    """验证未核验结果不会阻断保存流程。"""
    checks = [
        AddressCheckOut(
            address="ns=2;s=A", status=CHECK_UNVERIFIED, detail=None
        )
    ]
    raise_if_rejected(checks, field_of={})
    assert checks[0].status == CHECK_UNVERIFIED

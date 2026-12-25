"""验证 OPC UA 写值变体类型解析、边界校验与错误传播单元测试契约。"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from asyncua import ua
from asyncua.ua.uaerrors import (
    BadAttributeIdInvalid,
    BadNodeIdUnknown,
    BadTimeout,
    BadUserAccessDenied,
)

from collector_server.apps.collect.drivers.base import WriteRejected
from unit.opcua_driver_fakes import FakeNode, make_driver, make_spec


@pytest.mark.parametrize(
    ("data_type_id", "raw_value", "expected_variant_type", "expected_value"),
    [
        pytest.param(
            ua.ObjectIds.Float, 2, ua.VariantType.Float, 2.0, id="int-to-float"
        ),
        pytest.param(
            ua.ObjectIds.Double,
            20,
            ua.VariantType.Double,
            20.0,
            id="int-to-double",
        ),
        pytest.param(
            ua.ObjectIds.Double,
            1e39,
            ua.VariantType.Double,
            1e39,
            id="large-double",
        ),
        pytest.param(
            ua.ObjectIds.Int32, 42, ua.VariantType.Int32, 42, id="int32"
        ),
        pytest.param(
            ua.ObjectIds.UInt16, 65535, ua.VariantType.UInt16, 65535, id="u16"
        ),
        pytest.param(
            ua.ObjectIds.SByte, -128, ua.VariantType.SByte, -128, id="sbyte"
        ),
        pytest.param(
            ua.ObjectIds.Byte, 255, ua.VariantType.Byte, 255, id="byte"
        ),
        pytest.param(
            ua.ObjectIds.Boolean,
            True,
            ua.VariantType.Boolean,
            True,
            id="boolean",
        ),
        pytest.param(
            ua.ObjectIds.String,
            "hello",
            ua.VariantType.String,
            "hello",
            id="string",
        ),
        pytest.param(
            ua.ObjectIds.ByteString,
            b"\x01\x02",
            ua.VariantType.ByteString,
            b"\x01\x02",
            id="bytestring",
        ),
        pytest.param(
            ua.ObjectIds.Float,
            [1.5, 2],
            ua.VariantType.Float,
            [1.5, 2.0],
            id="float-array",
        ),
        pytest.param(
            ua.ObjectIds.Float,
            [],
            ua.VariantType.Float,
            [],
            id="empty-float-array",
        ),
        pytest.param(
            ua.ObjectIds.Enumeration,
            3,
            ua.VariantType.Int32,
            3,
            id="enumeration-int32",
        ),
    ],
)
async def test_write_wraps_payload_with_resolved_variant_type(
    data_type_id: int,
    raw_value: object,
    expected_variant_type: ua.VariantType,
    expected_value: object,
) -> None:
    """验证已知数据类型的写值按节点声明变体类型收敛后下发。

    Args: data_type_id, raw_value, expected_variant_type, expected_value。
    """
    made, built = make_driver()
    await made.connect()
    made.load_points([make_spec("target")])
    built[0].types["ns=2;s=target"] = data_type_id

    await made.write("target", raw_value)

    written = built[0].built["ns=2;s=target"].written
    assert len(written) == 1
    variant = written[0]
    assert isinstance(variant, ua.Variant)
    assert variant.VariantType == expected_variant_type
    assert variant.Value == expected_value


@pytest.mark.parametrize(
    ("data_type_id", "bad_value"),
    [
        pytest.param(ua.ObjectIds.SByte, 128, id="sbyte-high"),
        pytest.param(ua.ObjectIds.Byte, -1, id="byte-low"),
        pytest.param(ua.ObjectIds.Int16, 40_000, id="int16-high"),
        pytest.param(ua.ObjectIds.UInt16, 65_536, id="uint16-high"),
        pytest.param(ua.ObjectIds.Int32, 2**31, id="int32-high"),
        pytest.param(ua.ObjectIds.UInt32, -1, id="uint32-low"),
        pytest.param(ua.ObjectIds.Int64, 2**63, id="int64-high"),
        pytest.param(ua.ObjectIds.UInt64, 2**64, id="uint64-high"),
        pytest.param(ua.ObjectIds.Int32, True, id="bool-for-int"),
        pytest.param(ua.ObjectIds.Int32, 1.5, id="float-for-int"),
        pytest.param(ua.ObjectIds.Float, True, id="bool-for-float"),
        pytest.param(ua.ObjectIds.Double, False, id="bool-for-double"),
        pytest.param(ua.ObjectIds.Float, float("inf"), id="inf-for-float"),
        pytest.param(ua.ObjectIds.Float, float("nan"), id="nan-for-float"),
        pytest.param(ua.ObjectIds.Float, 1e39, id="overflow-float32"),
        pytest.param(ua.ObjectIds.Double, 10**400, id="overflow-float64"),
        pytest.param(ua.ObjectIds.Boolean, 1, id="int-for-bool"),
        pytest.param(ua.ObjectIds.String, 123, id="int-for-string"),
        pytest.param(ua.ObjectIds.ByteString, "abc", id="str-for-bytes"),
        pytest.param(ua.ObjectIds.Float, None, id="null-for-float"),
        pytest.param(ua.ObjectIds.Int32, [1, True], id="bad-array-element"),
        pytest.param(ua.ObjectIds.Number, [], id="empty-array-abstract"),
    ],
)
async def test_write_rejects_incompatible_values_before_calling_node(
    data_type_id: int, bad_value: object
) -> None:
    """验证不兼容或越界写值在发起底层写入前抛出 WriteRejected。

    Args: data_type_id, bad_value。
    """
    made, built = make_driver()
    await made.connect()
    made.load_points([make_spec("target")])
    built[0].types["ns=2;s=target"] = data_type_id

    with pytest.raises(WriteRejected) as error:
        await made.write("target", bad_value)
    assert error.value.reason == "write_rejected"
    assert built[0].built["ns=2;s=target"].written == []


async def test_write_falls_back_when_datatype_is_abstract_or_non_builtin() -> (
    None
):
    """验证抽象或非内建数据类型回退为原值下发，状态码异常仍原样传播。"""
    made, built = make_driver()
    await made.connect()
    made.load_points(
        [
            make_spec("abstract_num"),
            make_spec("exotic"),
            make_spec("missing"),
            make_spec("not_var"),
            make_spec("denied"),
        ]
    )
    built[0].types["ns=2;s=abstract_num"] = ua.ObjectIds.Number
    built[0].types["ns=2;s=exotic"] = 99999
    built[0].variant_type_errors["ns=2;s=missing"] = BadNodeIdUnknown()
    built[0].variant_type_errors["ns=2;s=not_var"] = BadAttributeIdInvalid()
    built[0].variant_type_errors["ns=2;s=denied"] = BadUserAccessDenied()

    await made.write("abstract_num", 3.5)
    await made.write("abstract_num", [1.0, 2.0])
    await made.write("exotic", 7.25)
    assert built[0].built["ns=2;s=abstract_num"].written == [3.5, [1.0, 2.0]]
    assert built[0].built["ns=2;s=exotic"].written == [7.25]

    with pytest.raises(BadNodeIdUnknown):
        await made.write("missing", 1.0)
    with pytest.raises(BadAttributeIdInvalid):
        await made.write("not_var", 1.0)
    with pytest.raises(WriteRejected):
        await made.write("denied", 1.0)


@pytest.mark.parametrize(
    "failure",
    [TimeoutError, ConnectionResetError, BadTimeout],
)
async def test_write_propagates_unconfirmed_transport_and_timeout_errors(
    failure: type[Exception], monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证读取变体类型或下发写值时的传输与超时异常原样传播。

    Args: failure, monkeypatch。
    """
    made, built = make_driver()
    await made.connect()
    made.load_points([make_spec("probe_fail"), make_spec("write_fail")])
    built[0].variant_type_errors["ns=2;s=probe_fail"] = failure()
    with pytest.raises(failure):
        await made.write("probe_fail", 1.5)

    async def broken_write(node: FakeNode, value: object) -> None:
        """记录已发送变体后抛出模拟传输或超时异常。

        Args: node, value。
        """
        node.written.append(value)
        raise failure()

    monkeypatch.setattr(FakeNode, "write_value", broken_write)
    built[0].types["ns=2;s=write_fail"] = ua.ObjectIds.Float
    with pytest.raises(failure):
        await made.write("write_fail", 2)
    written = built[0].built["ns=2;s=write_fail"].written
    assert len(written) == 1
    assert isinstance(written[0], ua.Variant)
    assert written[0].VariantType == ua.VariantType.Float
    assert written[0].Value == 2.0


async def test_write_validates_non_primitive_variant_types() -> None:
    """验证非原始变体类型直接透传并由 Variant 构造兜底拒绝非法空值。"""
    made, built = make_driver()
    await made.connect()
    made.load_points([make_spec("stamp"), make_spec("guid_node")])
    built[0].types["ns=2;s=stamp"] = ua.ObjectIds.DateTime
    built[0].types["ns=2;s=guid_node"] = ua.ObjectIds.Guid

    moment = datetime(2026, 6, 15, 8, 0, 0, tzinfo=UTC)
    await made.write("stamp", moment)
    written = built[0].built["ns=2;s=stamp"].written
    assert len(written) == 1
    assert isinstance(written[0], ua.Variant)
    assert written[0].VariantType == ua.VariantType.DateTime
    assert written[0].Value == moment

    with pytest.raises(WriteRejected) as error:
        await made.write("guid_node", None)
    assert error.value.reason == "write_rejected"
    assert built[0].built["ns=2;s=guid_node"].written == []

"""验证 OPC UA 质量位映射、时间戳取舍、异常分类与数据类型转换契约。"""

from datetime import UTC, datetime

import pytest
from asyncua import ua
from asyncua.ua.uaerrors import (
    BadNodeIdUnknown,
    BadServerUriInvalid,
    BadUserAccessDenied,
    UaStringParsingError,
)

from collector_server.apps.collect.drivers.opcua import mapping

FALLBACK_MS = 1_700_000_000_000  # 测试兜底时间戳（毫秒）
MOMENT_MS = 1_767_323_045_000  # 2026-01-02T03:04:05Z 对应毫秒时间戳


def test_good_status_maps_to_good() -> None:
    """验证 Good 状态码映射为 good 质量。"""
    assert mapping.quality_of(ua.StatusCode(0)) == "good"


def test_uncertain_severity_maps_to_uncertain() -> None:
    """验证 Uncertain 级别状态码映射为 uncertain 质量。"""
    assert mapping.quality_of(ua.StatusCode(0x40000000)) == "uncertain"


def test_bad_severity_maps_to_bad() -> None:
    """验证 Bad 级别状态码映射为 bad 质量。"""
    assert mapping.quality_of(ua.StatusCode(0x80000000)) == "bad"


def test_missing_status_maps_to_bad() -> None:
    """验证缺失状态码映射为 bad 质量。"""
    assert mapping.quality_of(None) == "bad"


def test_source_timestamp_wins_over_server_timestamp() -> None:
    """验证源时间戳优先于服务端时间戳。"""
    value = ua.DataValue(
        Value=ua.Variant(1.0),
        SourceTimestamp=datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC),
        ServerTimestamp=datetime(2026, 1, 2, 3, 9, 5, tzinfo=UTC),
    )
    assert mapping.timestamp_ms_of(value, fallback_ms=FALLBACK_MS) == MOMENT_MS


def test_server_timestamp_is_used_when_source_is_absent() -> None:
    """验证缺少源时间戳时采用服务端时间戳。"""
    value = ua.DataValue(
        Value=ua.Variant(1.0),
        ServerTimestamp=datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC),
    )
    assert mapping.timestamp_ms_of(value, fallback_ms=FALLBACK_MS) == MOMENT_MS


def test_naive_timestamp_is_read_as_utc() -> None:
    """验证无时区时间戳按 UTC 解释。"""
    naive = datetime(2026, 1, 2, 3, 4, 5)  # noqa: DTZ001
    value = ua.DataValue(Value=ua.Variant(1.0), SourceTimestamp=naive)
    assert mapping.timestamp_ms_of(value, fallback_ms=FALLBACK_MS) == MOMENT_MS


def test_fallback_is_used_when_both_timestamps_are_absent() -> None:
    """验证源和服务端时间戳均缺失时使用兜底时间戳。"""
    value = ua.DataValue(Value=ua.Variant(1.0))
    assert (
        mapping.timestamp_ms_of(value, fallback_ms=FALLBACK_MS) == FALLBACK_MS
    )


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (BadUserAccessDenied(), "auth"),
        (BadNodeIdUnknown(), "config"),
        (BadServerUriInvalid(), "config"),
        (UaStringParsingError("坏串"), "config"),
        (ConnectionResetError(), "transient"),
        (TimeoutError(), "transient"),
        (RuntimeError("谁知道"), "transient"),
    ],
    ids=[
        "auth",
        "unknown-node",
        "server-uri",
        "bad-address",
        "reset",
        "timeout",
        "unknown",
    ],
)
def test_error_category(error: Exception, expected: str) -> None:
    """验证不同 OPC UA 与系统异常映射为预期错误类别。

    Args: error, expected。
    """
    assert mapping.category_of(error) == expected


def test_address_is_parsed_into_a_node_id() -> None:
    """验证合法地址字符串解析为对应 NodeId。"""
    node_id = mapping.node_id_of("ns=2;s=Temp1")
    assert node_id.to_string() == "ns=2;s=Temp1"


def test_malformed_address_raises_instead_of_yielding_a_wrong_node() -> None:
    """验证非法地址字符串抛出异常而非返回错误节点。"""
    with pytest.raises(ua.UaError):
        mapping.node_id_of("这不是寻址串")


def _type_read(identifier: int, namespace: int = 0) -> ua.DataValue:
    """构造承载指定数据类型 NodeId 的属性读取结果。

    Args: identifier, namespace。
    """
    return ua.DataValue(
        Value=ua.Variant(
            ua.NodeId(identifier, namespace), ua.VariantType.NodeId
        ),
        StatusCode_=ua.StatusCode(0),
    )


@pytest.mark.parametrize(
    ("identifier", "expected"),
    [
        (ua.ObjectIds.Boolean, "bool"),
        (ua.ObjectIds.Int16, "int"),
        (ua.ObjectIds.UInt32, "int"),
        (ua.ObjectIds.Int64, "int"),
        (ua.ObjectIds.UInt64, "int"),
        (ua.ObjectIds.Integer, "int"),
        (ua.ObjectIds.UInteger, "int"),
        (ua.ObjectIds.Enumeration, "int"),
        (ua.ObjectIds.Float, "float"),
        (ua.ObjectIds.Double, "float"),
        (ua.ObjectIds.String, "string"),
        (ua.ObjectIds.LocalizedText, "string"),
    ],
    ids=[
        "bool",
        "int16",
        "uint32",
        "int64",
        "uint64",
        "integer",
        "uinteger",
        "enum",
        "float",
        "double",
        "str",
        "text",
    ],
)
def test_builtin_types_map_to_the_four_wire_literals(
    identifier: int, expected: str
) -> None:
    """验证内建类型映射为约定的四种协议字面量。

    Args: identifier, expected。
    """
    found = mapping.data_types_of(["ns=2;s=T"], [_type_read(identifier)])
    assert found == {"ns=2;s=T": expected}


@pytest.mark.parametrize(
    ("value", "why"),
    [
        (_type_read(ua.ObjectIds.DateTime), "认不出的内建类型"),
        (_type_read(3001, namespace=2), "现场自定义的类型"),
        (
            ua.DataValue(
                Value=ua.Variant(
                    ua.NodeId(ua.ObjectIds.Float), ua.VariantType.NodeId
                ),
                StatusCode_=ua.StatusCode(0x80000000),
            ),
            "读回来是坏的",
        ),
        (ua.DataValue(Value=None, StatusCode_=ua.StatusCode(0)), "回包没有值"),
    ],
    ids=["unmapped", "custom", "bad-status", "no-value"],
)
def test_an_untranslatable_type_is_left_out_instead_of_guessed(
    value: ua.DataValue, why: str
) -> None:
    """验证无法映射或异常的类型结果被省略而非猜测默认值。

    Args: value, why。
    """
    assert mapping.data_types_of(["ns=2;s=T"], [value]) == {}, why


def test_a_short_reply_only_types_the_ones_it_answered() -> None:
    """验证返回长度不足时仅对已返回位置的地址记录类型。"""
    found = mapping.data_types_of(
        ["ns=2;s=A", "ns=2;s=B"], [_type_read(ua.ObjectIds.Boolean)]
    )
    assert found == {"ns=2;s=A": "bool"}

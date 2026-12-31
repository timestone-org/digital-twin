"""验证数据类型映射、默认值与取值范围及有限性校验契约。"""

from typing import Any

import pytest
from asyncua import ua

from opcua_server.apps.instance.errors import NodeValueRejected
from opcua_server.apps.instance.runtime.datatypes import (
    DATA_TYPE_NAMES,
    coerce,
    default_value,
    require_finite_json,
    variant_type,
)


@pytest.mark.parametrize("name", DATA_TYPE_NAMES)
def test_every_declared_type_maps_to_a_variant_type(name: str) -> None:
    """验证每个已声明数据类型均可映射为 VariantType。Args: name。"""
    assert isinstance(variant_type(name), ua.VariantType)


@pytest.mark.parametrize("name", DATA_TYPE_NAMES)
def test_every_declared_type_has_a_default_value(name: str) -> None:
    """验证每个已声明数据类型均提供非空默认值。Args: name。"""
    assert default_value(name) is not None


def test_unknown_type_is_rejected() -> None:
    """验证映射未知数据类型被拒绝。"""
    with pytest.raises(NodeValueRejected):
        variant_type("int128")


def test_unknown_type_has_no_default() -> None:
    """验证获取未知数据类型默认值被拒绝。"""
    with pytest.raises(NodeValueRejected):
        default_value("int128")


@pytest.mark.parametrize(
    ("value", "data_type", "expected"),
    [
        (7, "int32", 7),
        (-8, "int64", -8),
        (1, "double", 1.0),
        (2.5, "float", 2.5),
        (True, "boolean", True),
        ("温度", "string", "温度"),
        (b"\x01", "byte_string", b"\x01"),
        ("ab", "byte_string", b"ab"),
    ],
    ids=[
        "int32",
        "int64",
        "int-widens-to-double",
        "float",
        "boolean",
        "non-ascii-string",
        "bytes",
        "str-encodes-to-bytes",
    ],
)
def test_accepted_values_are_coerced(
    value: Any, data_type: str, expected: Any
) -> None:
    """验证合法值按目标数据类型完成转换。Args: value, data_type, expected。"""
    assert coerce(value, data_type) == expected


@pytest.mark.parametrize(
    ("data_type", "value"),
    [
        ("int32", 2**31),
        ("int32", -(2**31) - 1),
        ("int64", 2**63),
        ("int64", -(2**63) - 1),
    ],
    ids=["int32-high", "int32-low", "int64-high", "int64-low"],
)
def test_out_of_range_integers_are_rejected(data_type: str, value: int) -> None:
    """验证越界整数被拒绝。Args: data_type, value。"""
    with pytest.raises(NodeValueRejected):
        coerce(value, data_type)


@pytest.mark.parametrize(
    ("data_type", "value"),
    [
        ("int32", 2**31 - 1),
        ("int32", -(2**31)),
        ("int64", 2**63 - 1),
        ("int64", -(2**63)),
    ],
    ids=["int32-max", "int32-min", "int64-max", "int64-min"],
)
def test_range_boundaries_are_accepted(data_type: str, value: int) -> None:
    """验证整数边界值可被接受。Args: data_type, value。"""
    assert coerce(value, data_type) == value


def test_boolean_is_not_an_integer() -> None:
    """验证布尔值不被接受为整数。"""
    with pytest.raises(NodeValueRejected):
        coerce(True, "int32")


def test_boolean_is_not_a_double() -> None:
    """验证布尔值不被接受为双精度浮点。"""
    with pytest.raises(NodeValueRejected):
        coerce(False, "double")


def test_string_is_not_silently_parsed_into_a_number() -> None:
    """验证数字字符串不被隐式解析为整数。"""
    with pytest.raises(NodeValueRejected):
        coerce("12", "int32")


def test_truthy_string_is_not_a_boolean() -> None:
    """验证字符串不被隐式解析为布尔值。"""
    with pytest.raises(NodeValueRejected):
        coerce("false", "boolean")


def test_number_is_not_silently_stringified() -> None:
    """验证数字不被隐式转换为字符串。"""
    with pytest.raises(NodeValueRejected):
        coerce(12, "string")


def test_float_is_not_truncated_into_an_integer() -> None:
    """验证浮点数不被截断为整数。"""
    with pytest.raises(NodeValueRejected):
        coerce(1.5, "int32")


def test_null_is_rejected_for_every_type() -> None:
    """验证空值被拒绝。"""
    with pytest.raises(NodeValueRejected):
        coerce(None, "double")


def test_unknown_type_rejects_any_value() -> None:
    """验证未知数据类型拒绝任意取值。"""
    with pytest.raises(NodeValueRejected):
        coerce(1, "int128")


def test_byte_string_rejects_unrelated_objects() -> None:
    """验证字节串类型拒绝非字节与非字符串对象。"""
    with pytest.raises(NodeValueRejected):
        coerce(1, "byte_string")


def test_empty_string_is_a_valid_value() -> None:
    """验证空字符串为合法字符串值。"""
    assert coerce("", "string") == ""


def test_zero_is_a_valid_integer() -> None:
    """验证零为合法整数值。"""
    assert coerce(0, "int32") == 0


@pytest.mark.parametrize("data_type", ["float", "double"])
@pytest.mark.parametrize(
    "value", [float("nan"), float("inf"), float("-inf"), 10**400]
)
def test_nonfinite_or_unrepresentable_reals_are_rejected(
    data_type: str, value: object
) -> None:
    """验证非有限或不可表示的实数被拒绝。Args: data_type, value。"""
    with pytest.raises(NodeValueRejected):
        coerce(value, data_type)


@pytest.mark.parametrize("value", [1e40, -1e40])
def test_float_values_outside_float32_range_are_rejected(value: float) -> None:
    """验证超出 float32 范围的浮点值被拒绝。Args: value。"""
    with pytest.raises(NodeValueRejected):
        coerce(value, "float")


@pytest.mark.parametrize(
    "value", [3.4028234663852886e38, -3.4028234663852886e38]
)
def test_float32_range_boundaries_are_accepted(value: float) -> None:
    """验证 float32 范围边界值可被接受。Args: value。"""
    assert coerce(value, "float") == value


@pytest.mark.parametrize(
    "value", [float("nan"), {"nested": [float("inf")]}, (float("-inf"),)]
)
def test_json_initial_values_reject_nonfinite_values_at_any_depth(
    value: object,
) -> None:
    """验证嵌套 JSON 初值中的非有限数均被拒绝。Args: value。"""
    with pytest.raises(NodeValueRejected):
        require_finite_json(value)


def test_json_initial_values_keep_finite_values_and_strings() -> None:
    """验证合法 JSON 有限值与字符串原样通过校验。"""
    value = {"nested": [2.5, "NaN", None, (True,)]}
    require_finite_json(value)
    assert value == {"nested": [2.5, "NaN", None, (True,)]}

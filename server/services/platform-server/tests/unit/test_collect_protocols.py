"""协议、读取模式与数据类型闭合集合的完整性和收窄校验契约测试。"""

import pytest

import collectwire
from collectwire import DATA_TYPES
from platform_server.apps.collect.protocols import (
    PROTOCOLS,
    READ_MODES,
    UnknownLiteral,
    as_data_type,
    as_protocol,
    as_read_mode,
    sql_values,
)


def test_the_closed_sets_are_sorted_and_complete() -> None:
    """验证协议、读取模式与数据类型集合有序且完整。"""
    assert PROTOCOLS == ("http", "modbus_tcp", "opcua", "s7")
    assert READ_MODES == ("poll", "subscribe")
    assert DATA_TYPES == ("bool", "float", "int", "string")


def test_the_read_modes_match_what_the_collector_understands() -> None:
    """验证平台侧读取模式集合与采集协议包一致。"""
    assert set(READ_MODES) == set(collectwire.READ_MODES)


def test_a_check_constraint_list_quotes_every_value() -> None:
    """验证约束列表格式化函数为每个枚举值添加单引号。"""
    assert sql_values(READ_MODES) == "'poll', 'subscribe'"


def test_a_known_protocol_narrows() -> None:
    """验证已知协议字面量可通过类型收窄校验。"""
    assert as_protocol("opcua") == "opcua"
    assert as_protocol("modbus_tcp") == "modbus_tcp"
    assert as_protocol("http") == "http"
    assert as_protocol("s7") == "s7"


def test_an_unknown_protocol_is_refused() -> None:
    """验证未知协议字面量抛出 UnknownLiteral 异常。"""
    with pytest.raises(UnknownLiteral):
        as_protocol("bacnet")


def test_both_read_modes_narrow() -> None:
    """验证已知读取模式可通过类型收窄校验。"""
    assert as_read_mode("poll") == "poll"
    assert as_read_mode("subscribe") == "subscribe"


def test_an_unknown_read_mode_is_refused() -> None:
    """验证未知读取模式抛出 UnknownLiteral 异常。"""
    with pytest.raises(UnknownLiteral):
        as_read_mode("stream")


def test_every_data_type_narrows() -> None:
    """验证所有已知数据类型均可通过类型收窄校验。"""
    assert [as_data_type(name) for name in DATA_TYPES] == list(DATA_TYPES)


def test_an_unknown_data_type_is_refused() -> None:
    """验证未知数据类型抛出 UnknownLiteral 异常。"""
    with pytest.raises(UnknownLiteral):
        as_data_type("decimal")

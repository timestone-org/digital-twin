"""守驱动注册表：认识的协议造得出驱动，不认识的**响亮失败**。

⚠ 静默给一个什么都不干的驱动，表现是「配置好了但永远没有数据」。
"""

import pytest

from collector_server.apps.collect.drivers.base import DriverConnection
from collector_server.apps.collect.drivers.http.driver import HttpDriver
from collector_server.apps.collect.drivers.modbus_tcp.driver import (
    ModbusTcpDriver,
)
from collector_server.apps.collect.drivers.opcua.driver import OpcuaDriver
from collector_server.apps.collect.drivers.registry import (
    PROTOCOL_MODBUS_TCP,
    PROTOCOL_OPCUA,
    PROTOCOL_S7,
    create_driver,
    supported_protocols,
)
from collector_server.apps.collect.drivers.s7.driver import S7Driver
from collector_server.apps.collect.errors import UnknownProtocol

CONNECTION = DriverConnection(endpoint="opc.tcp://127.0.0.1:4840/x")


def test_supported_protocols_are_explicit() -> None:
    assert supported_protocols() == ("http", "modbus_tcp", "opcua", "s7")


def test_opcua_protocol_builds_the_opcua_driver() -> None:
    assert isinstance(create_driver(PROTOCOL_OPCUA, CONNECTION), OpcuaDriver)


def test_modbus_tcp_protocol_builds_a_read_only_driver() -> None:
    connection = DriverConnection(endpoint="modbus.tcp://127.0.0.1:502")
    assert isinstance(
        create_driver(PROTOCOL_MODBUS_TCP, connection), ModbusTcpDriver
    )


def test_s7_protocol_builds_a_read_only_driver() -> None:
    connection = DriverConnection(endpoint="s7://127.0.0.1:102")
    driver = create_driver(PROTOCOL_S7, connection)
    assert isinstance(driver, S7Driver)
    assert driver.capabilities.is_write_supported is False


def test_unknown_protocol_is_refused() -> None:
    with pytest.raises(UnknownProtocol) as raised:
        create_driver("bacnet", CONNECTION)
    assert raised.value.reason == "unknown_protocol"


def test_http_protocol_builds_a_read_only_poll_driver() -> None:
    connection = DriverConnection(endpoint="http://127.0.0.1:18080/data")
    assert isinstance(create_driver("http", connection), HttpDriver)

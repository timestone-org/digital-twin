"""验证驱动注册表按协议构建对应驱动并拒绝未知协议。"""

from pathlib import Path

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

# 默认测试连接
CONNECTION = DriverConnection(endpoint="opc.tcp://127.0.0.1:4840/x")


def test_supported_protocols_are_explicit() -> None:
    """验证注册表显式列出全部受支持协议。"""
    assert supported_protocols() == ("http", "modbus_tcp", "opcua", "s7")


def test_opcua_protocol_builds_the_opcua_driver() -> None:
    """验证 OPC UA 协议构建 OpcuaDriver。"""
    assert isinstance(create_driver(PROTOCOL_OPCUA, CONNECTION), OpcuaDriver)


def test_modbus_tcp_protocol_builds_a_read_only_driver() -> None:
    """验证 Modbus TCP 协议构建 ModbusTcpDriver。"""
    connection = DriverConnection(endpoint="modbus.tcp://127.0.0.1:502")
    assert isinstance(
        create_driver(PROTOCOL_MODBUS_TCP, connection), ModbusTcpDriver
    )


def test_s7_protocol_builds_a_read_only_driver() -> None:
    """验证 S7 协议构建不支持写入的 S7Driver。"""
    connection = DriverConnection(endpoint="s7://127.0.0.1:102")
    driver = create_driver(PROTOCOL_S7, connection)
    assert isinstance(driver, S7Driver)
    assert driver.capabilities.is_write_supported is False


def test_unknown_protocol_is_refused() -> None:
    """验证未知协议会被拒绝并抛出 UnknownProtocol。"""
    with pytest.raises(UnknownProtocol) as raised:
        create_driver("bacnet", CONNECTION)
    assert raised.value.reason == "unknown_protocol"


def test_http_protocol_builds_a_read_only_poll_driver() -> None:
    """验证 HTTP 协议构建 HttpDriver。"""
    connection = DriverConnection(endpoint="http://127.0.0.1:18080/data")
    assert isinstance(create_driver("http", connection), HttpDriver)


def test_opcua_protocol_forwards_pki_dir(tmp_path: Path) -> None:
    """验证 OPC UA 协议将客户端证书目录透传给驱动实例。

    Args: tmp_path。
    """
    driver = create_driver(PROTOCOL_OPCUA, CONNECTION, opcua_pki_dir=tmp_path)
    assert isinstance(driver, OpcuaDriver)
    assert driver._pki_dir == tmp_path

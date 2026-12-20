"""按协议名注册并创建采集驱动实例（ADR-0011）。"""

from collections.abc import Callable, Mapping
from pathlib import Path

from collector_server.apps.collect.drivers.base import Driver, DriverConnection
from collector_server.apps.collect.drivers.http.driver import HttpDriver
from collector_server.apps.collect.drivers.modbus_tcp.driver import (
    ModbusTcpDriver,
)
from collector_server.apps.collect.drivers.opcua.driver import OpcuaDriver
from collector_server.apps.collect.drivers.s7.driver import S7Driver
from collector_server.apps.collect.errors import UnknownProtocol

DriverFactory = Callable[[DriverConnection], Driver]

PROTOCOL_OPCUA = "opcua"  # OPC UA 协议标识
PROTOCOL_MODBUS_TCP = "modbus_tcp"  # Modbus TCP 协议标识
PROTOCOL_HTTP = "http"  # HTTP 协议标识
PROTOCOL_S7 = "s7"  # 西门子 S7 协议标识


def _build_opcua(
    connection: DriverConnection, pki_dir: Path | None = None
) -> Driver:
    """构建 OPC UA 采集驱动实例。

    Args: connection, pki_dir。
    """
    return OpcuaDriver(connection=connection, pki_dir=pki_dir)


def _build_modbus_tcp(connection: DriverConnection) -> Driver:
    """构建 Modbus TCP 采集驱动实例。

    Args: connection。
    """
    return ModbusTcpDriver(connection=connection)


def _build_http(connection: DriverConnection) -> Driver:
    """构建 HTTP 采集驱动实例。

    Args: connection。
    """
    return HttpDriver(connection=connection)


def _build_s7(connection: DriverConnection) -> Driver:
    """构建西门子 S7 采集驱动实例。

    Args: connection。
    """
    return S7Driver(connection=connection)


_FACTORIES: Mapping[str, DriverFactory] = {  # 协议名到驱动工厂的映射
    PROTOCOL_HTTP: _build_http,
    PROTOCOL_MODBUS_TCP: _build_modbus_tcp,
    PROTOCOL_OPCUA: _build_opcua,
    PROTOCOL_S7: _build_s7,
}


def supported_protocols() -> tuple[str, ...]:
    """返回已实现的协议名集合，按字典序排列。"""
    return tuple(sorted(_FACTORIES))


def supports_startup_tcp_probe(protocol: str) -> bool:
    """判断协议是否允许在启动阶段执行 TCP 探测。

    Args: protocol。
    """
    return protocol == PROTOCOL_OPCUA


def create_driver(
    protocol: str,
    connection: DriverConnection,
    *,
    opcua_pki_dir: Path | None = None,
) -> Driver:
    """按协议名创建对应采集驱动实例，未注册时抛出异常。

    Args: protocol, connection, opcua_pki_dir。
    """
    factory = _FACTORIES.get(protocol)
    if factory is None:
        raise UnknownProtocol(f"没有实现这种协议的驱动：{protocol}")
    if protocol == PROTOCOL_OPCUA:
        return _build_opcua(connection, opcua_pki_dir)
    return factory(connection)

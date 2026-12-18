"""protocol → 驱动工厂。**新增一种协议只在这里加一行。**

计划侧只认识 protocol 这个字符串，不认识任何驱动类型（ADR-0011）。
"""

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

# ⚠ 取值是字符串常量，与计划里的 `protocol` 逐字一致（禁数字枚举）
PROTOCOL_OPCUA = "opcua"
PROTOCOL_MODBUS_TCP = "modbus_tcp"
PROTOCOL_HTTP = "http"
PROTOCOL_S7 = "s7"


def _build_opcua(
    connection: DriverConnection, pki_dir: Path | None = None
) -> Driver:
    return OpcuaDriver(connection=connection, pki_dir=pki_dir)


def _build_modbus_tcp(connection: DriverConnection) -> Driver:
    return ModbusTcpDriver(connection=connection)


def _build_http(connection: DriverConnection) -> Driver:
    return HttpDriver(connection=connection)


def _build_s7(connection: DriverConnection) -> Driver:
    return S7Driver(connection=connection)


_FACTORIES: Mapping[str, DriverFactory] = {
    PROTOCOL_HTTP: _build_http,
    PROTOCOL_MODBUS_TCP: _build_modbus_tcp,
    PROTOCOL_OPCUA: _build_opcua,
    PROTOCOL_S7: _build_s7,
}


def supported_protocols() -> tuple[str, ...]:
    """已实现的协议名，按字典序。"""
    return tuple(sorted(_FACTORIES))


def supports_startup_tcp_probe(protocol: str) -> bool:
    """受网络授权约束的协议只由驱动自己探测。

    Args: protocol。
    """
    return protocol == PROTOCOL_OPCUA


def create_driver(
    protocol: str,
    connection: DriverConnection,
    *,
    opcua_pki_dir: Path | None = None,
) -> Driver:
    """按协议名造驱动；没有实现就抛，绝不静默给一个什么都不干的驱动。

    Args: protocol, connection, opcua_pki_dir。
    """
    factory = _FACTORIES.get(protocol)
    if factory is None:
        raise UnknownProtocol(f"没有实现这种协议的驱动：{protocol}")
    if protocol == PROTOCOL_OPCUA:
        return _build_opcua(connection, opcua_pki_dir)
    return factory(connection)

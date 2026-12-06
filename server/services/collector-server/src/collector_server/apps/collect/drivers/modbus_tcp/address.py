"""将协议无关点位配置解析为只读 Modbus 采样点。"""

from dataclasses import dataclass

from collector_server.apps.collect.drivers.base import PointSpec
from collectwire.modbus import AddressInvalid, ModbusAddress, parse_address

__all__ = ["AddressInvalid", "ModbusPoint", "parse_point"]


@dataclass(frozen=True)
class ModbusPoint(ModbusAddress):
    """用于编排采样块的点位。"""

    point_code: str


def parse_point(spec: PointSpec) -> ModbusPoint:
    """核验配置的地址和平台类型。Args: spec。"""
    address = parse_address(spec.address)
    if spec.data_type is not None and spec.data_type != address.data_type:
        raise AddressInvalid("点位数据类型与 Modbus 解码类型不一致")
    return ModbusPoint(
        address.area, address.offset, address.kind, spec.point_code
    )

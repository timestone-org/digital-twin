"""提供点位配置到只读 Modbus 采样点的解析能力。"""

from dataclasses import dataclass

from collector_server.apps.collect.drivers.base import PointSpec
from collectwire.modbus import AddressInvalid, ModbusAddress, parse_address

__all__ = ["AddressInvalid", "ModbusPoint", "parse_point"]


@dataclass(frozen=True)
class ModbusPoint(ModbusAddress):
    """表示用于编排采样块的 Modbus 点位。"""

    point_code: str


def parse_point(spec: PointSpec) -> ModbusPoint:
    """解析并校验点位的 Modbus 地址与数据类型。

    Args: spec。
    """
    address = parse_address(spec.address)
    if spec.data_type is not None and spec.data_type != address.data_type:
        raise AddressInvalid("点位数据类型与 Modbus 解码类型不一致")
    return ModbusPoint(
        address.area, address.offset, address.kind, spec.point_code
    )

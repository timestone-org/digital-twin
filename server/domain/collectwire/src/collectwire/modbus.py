"""只读 Modbus 点位配置的地址语法、宽度与平台类型。"""

from dataclasses import dataclass
from typing import Literal, cast

from collectwire.datatypes import DataType

Area = Literal["coil", "discrete", "holding", "input"]
ValueKind = Literal[
    "bool", "float32", "float64", "int16", "int32", "uint16", "uint32"
]

BIT_AREAS = frozenset({"coil", "discrete"})  # 位寻址区域集合
REGISTER_AREAS = frozenset({"holding", "input"})  # 寄存器寻址区域集合
KINDS: dict[str, tuple[int, DataType]] = {  # 值类型对应的宽度与平台类型
    "bool": (1, "bool"),
    "int16": (1, "int"),
    "uint16": (1, "int"),
    "int32": (2, "int"),
    "uint32": (2, "int"),
    "float32": (2, "float"),
    "float64": (4, "float"),
}
ADDRESS_PARTS = 3  # 地址串分隔段数
ADDRESS_SPACE_SIZE = 65536  # 单个区域地址空间大小


class AddressInvalid(ValueError):
    """寻址串不满足受支持的只读语法。"""


@dataclass(frozen=True)
class ModbusAddress:
    """已验证的 Modbus 点位。"""

    area: Area
    offset: int
    kind: ValueKind

    @property
    def width(self) -> int:
        """解码占用的位或寄存器数。"""
        return KINDS[self.kind][0]

    @property
    def data_type(self) -> DataType:
        """解码后的平台点位类型。"""
        return KINDS[self.kind][1]


def parse_address(address: str) -> ModbusAddress:
    """解析 `area:zero_based_offset:value_kind`。

    Args: address。
    """
    parts = address.strip().lower().split(":")
    if len(parts) != ADDRESS_PARTS:
        raise AddressInvalid("地址必须是 area:zero_based_offset:value_kind")
    area, raw_offset, kind = parts
    if area not in BIT_AREAS | REGISTER_AREAS or kind not in KINDS:
        raise AddressInvalid("地址区域或值类型不受支持")
    try:
        offset = int(raw_offset)
    except ValueError as error:
        raise AddressInvalid("地址偏移必须是十进制整数") from error
    if not 0 <= offset < ADDRESS_SPACE_SIZE:
        raise AddressInvalid("地址偏移必须在 0..65535")
    width, _ = KINDS[kind]
    if area in BIT_AREAS and kind != "bool":
        raise AddressInvalid("位区域只能读取 bool")
    if area in REGISTER_AREAS and kind == "bool":
        raise AddressInvalid("寄存器区域不能按 bool 解码")
    if offset + width > ADDRESS_SPACE_SIZE:
        raise AddressInvalid("多寄存器值越过地址上限")
    return ModbusAddress(
        area=cast(Area, area),
        offset=offset,
        kind=cast(ValueKind, kind),
    )

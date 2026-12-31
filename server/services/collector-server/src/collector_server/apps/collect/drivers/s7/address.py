"""将协议无关点位配置解析为只读西门子 S7 采样点。"""

from dataclasses import dataclass

from collector_server.apps.collect.drivers.base import PointSpec
from collectwire.s7 import (
    S7Address,
    S7AddressInvalid,
    parse_s7_address,
)

__all__ = ["S7AddressInvalid", "S7Point", "parse_point"]


@dataclass(frozen=True, kw_only=True)
class S7Point(S7Address):
    """用于编排 S7 采样块的已验证点位。"""

    point_code: str


def parse_point(spec: PointSpec) -> S7Point:
    """核验配置的地址和平台类型。

    Args: spec。
    """
    address = parse_s7_address(spec.address)
    if spec.data_type is not None and spec.data_type != address.data_type:
        raise S7AddressInvalid("点位数据类型与 S7 解码类型不一致")
    return S7Point(
        area=address.area,
        db_number=address.db_number,
        byte_offset=address.byte_offset,
        bit_offset=address.bit_offset,
        kind=address.kind,
        str_length=address.str_length,
        point_code=spec.point_code,
    )

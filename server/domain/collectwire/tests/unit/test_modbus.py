"""只读 Modbus 点位寻址的前后端共用取值样例。"""

import json
from pathlib import Path

import pytest

from collectwire.modbus import AddressInvalid, parse_address

CASES = (  # Modbus 地址样例文件路径
    Path(__file__).resolve().parents[1] / "fixtures" / "modbus_addresses.json"
)


@pytest.mark.parametrize(
    ("address", "expected"), json.loads(CASES.read_text()).items()
)
def test_configuration_address_matches_runtime_type(
    address: str,
    expected: str | None,
) -> None:
    """验证样例地址解析出的类型与预期结果一致。

    Args: address, expected。
    """
    if expected is None:
        with pytest.raises(AddressInvalid):
            parse_address(address)
    else:
        assert parse_address(address).data_type == expected


def test_register_width_matches_address_extent() -> None:
    """验证不同数值类型占用的寄存器宽度准确。"""
    assert parse_address("input:65535:int16").width == 1
    assert parse_address("input:65534:uint32").width == 2
    assert parse_address("input:65532:float64").width == 4

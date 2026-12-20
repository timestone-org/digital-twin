"""核对协议寻址语法与点位数据类型的一致性。"""

from collectwire.datatypes import DataType
from collectwire.modbus import AddressInvalid, parse_address
from collectwire.s7 import S7AddressInvalid, parse_s7_address
from lib.errors.base import FieldError
from platform_server.apps.collect.errors import PointInvalid
from platform_server.apps.collect.models import CollectPoint
from platform_server.apps.collect.schemas import PointItemIn, PointUpdateIn
from platform_server.apps.collect.services.http_profile import (
    validate_http_address,
)


def _modbus_type(address: str, declared: str | None, prefix: str) -> DataType:
    """校验 Modbus 地址并推导其数据类型。Args: address, declared, prefix。"""
    try:
        derived = parse_address(address).data_type
    except AddressInvalid as error:
        raise PointInvalid(
            str(error),
            details=(
                FieldError(
                    field=f"{prefix}address",
                    code="invalid_modbus_address",
                    message=str(error),
                ),
            ),
        ) from error
    if declared is not None and declared != derived:
        message = f"Modbus 寻址串要求数据类型 {derived}，当前为 {declared}"
        raise PointInvalid(
            message,
            details=(
                FieldError(
                    field=f"{prefix}data_type",
                    code="modbus_type_mismatch",
                    message=message,
                ),
            ),
        )
    return derived


def _s7_type(address: str, declared: str | None, prefix: str) -> DataType:
    """校验 S7 地址并推导其数据类型。Args: address, declared, prefix。"""
    try:
        derived = parse_s7_address(address).data_type
    except S7AddressInvalid as error:
        raise PointInvalid(
            str(error),
            details=(
                FieldError(
                    field=f"{prefix}address",
                    code="invalid_s7_address",
                    message=str(error),
                ),
            ),
        ) from error
    if declared is not None and declared != derived:
        message = f"S7 寻址串要求数据类型 {derived}，当前为 {declared}"
        raise PointInvalid(
            message,
            details=(
                FieldError(
                    field=f"{prefix}data_type",
                    code="s7_type_mismatch",
                    message=message,
                ),
            ),
        )
    return derived


def checked_item(
    protocol: str, item: PointItemIn, position: int
) -> PointItemIn:
    """校验新增点位地址并补齐协议推导数据类型。

    Args: protocol, item, position。
    """
    prefix = f"items[{position}]."
    validate_http_address(protocol, item.address, field=f"{prefix}address")
    if protocol not in ("modbus_tcp", "s7"):
        return item
    declared = item.data_type if "data_type" in item.model_fields_set else None
    derived = (
        _modbus_type(item.address, declared, prefix)
        if protocol == "modbus_tcp"
        else _s7_type(item.address, declared, prefix)
    )
    return item.model_copy(update={"data_type": derived})


def check_modbus_update(
    protocol: str,
    point: CollectPoint,
    patch: PointUpdateIn,
    *,
    prefix: str = "",
) -> None:
    """校验点位更新后的协议地址与数据类型一致性。

    Args: protocol, point, patch, prefix。
    """
    if patch.address is None and patch.data_type is None:
        return
    effective_address = patch.address or point.address
    effective_type = patch.data_type or point.data_type
    if protocol == "modbus_tcp":
        _modbus_type(effective_address, effective_type, prefix)
    elif protocol == "s7":
        _s7_type(effective_address, effective_type, prefix)

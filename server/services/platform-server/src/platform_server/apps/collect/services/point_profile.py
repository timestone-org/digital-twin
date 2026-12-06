"""在建点、修改和导入时核对协议寻址以及点位的值类型。"""

from collectwire.datatypes import DataType
from collectwire.modbus import AddressInvalid, parse_address
from lib.errors.base import FieldError
from platform_server.apps.collect.errors import PointInvalid
from platform_server.apps.collect.models import CollectPoint
from platform_server.apps.collect.schemas import PointItemIn, PointUpdateIn
from platform_server.apps.collect.services.http_profile import (
    validate_http_address,
)


def _modbus_type(address: str, declared: str | None, prefix: str) -> DataType:
    """核对 Modbus 地址的解码类型。Args: address, declared, prefix。"""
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


def checked_item(
    protocol: str, item: PointItemIn, position: int
) -> PointItemIn:
    """新建时验证地址，并为未指定数据类型的 Modbus 点位取解码类型。"""
    prefix = f"items[{position}]."
    validate_http_address(protocol, item.address, field=f"{prefix}address")
    if protocol != "modbus_tcp":
        return item
    declared = item.data_type if "data_type" in item.model_fields_set else None
    derived = _modbus_type(item.address, declared, prefix)
    return item.model_copy(update={"data_type": derived})


def check_modbus_update(
    protocol: str,
    point: CollectPoint,
    patch: PointUpdateIn,
    *,
    prefix: str = "",
) -> None:
    """以最新锁定行补齐未提交字段，再核对更新后的地址与类型。"""
    if protocol == "modbus_tcp" and (
        patch.address is not None or patch.data_type is not None
    ):
        _modbus_type(
            patch.address or point.address,
            patch.data_type or point.data_type,
            prefix,
        )

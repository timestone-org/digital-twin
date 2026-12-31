"""提供自定义地址空间浮点节点的原生写入值校验策略。"""

from collections.abc import Callable

from asyncua import ua
from asyncua.crypto.permission_rules import User, UserRole

from opcua_server.apps.instance.errors import NodeValueRejected
from opcua_server.apps.instance.runtime.addressspace import (
    CUSTOM_NAMESPACE_INDEX,
)
from opcua_server.apps.instance.runtime.datatypes import coerce, variant_type

ReadAttribute = Callable[[ua.NodeId, ua.AttributeIds], ua.DataValue]
# 可写访问权限位掩码
CURRENT_WRITE_MASK = 1 << int(ua.AccessLevel.CurrentWrite)


class NativeValuePolicy:
    """校验自定义浮点节点的原生写值范围与合法性。"""

    def __init__(self, read_attribute: ReadAttribute) -> None:
        """初始化节点属性读取器。Args: read_attribute。"""
        self._read_attribute = read_attribute

    def rejection(
        self, item: ua.WriteValue, user: User | None
    ) -> ua.StatusCode | None:
        """判断写值请求是否应被拒绝，合规时返回空。Args: item, user。"""
        data_type = self._data_type(item)
        if data_type is None:
            return None
        if (
            user is None or user.role != UserRole.Admin
        ) and not self._is_writable(item.NodeId):
            return None
        value = item.Value
        if value.StatusCode is not None and value.StatusCode.is_bad():
            return None
        variant = value.Value
        if variant is None or variant.VariantType != variant_type(data_type):
            return None
        try:
            coerce(variant.Value, data_type)
        except NodeValueRejected:
            return ua.StatusCode(ua.UInt32(ua.StatusCodes.BadOutOfRange))
        return None

    def _data_type(self, item: ua.WriteValue) -> str | None:
        """解析写入目标对应的浮点数据类型名称。Args: item。"""
        if (
            item.NodeId.NamespaceIndex != CUSTOM_NAMESPACE_INDEX
            or item.AttributeId != ua.AttributeIds.Value
        ):
            return None
        value = self._read_attribute(item.NodeId, ua.AttributeIds.DataType)
        if value.StatusCode is None or not value.StatusCode.is_good():
            return None
        identifier = value.Value.Value if value.Value is not None else None
        if (
            not isinstance(identifier, ua.NodeId)
            or identifier.NamespaceIndex != 0
        ):
            return None
        if identifier.Identifier == ua.ObjectIds.Float:
            return "float"
        if identifier.Identifier == ua.ObjectIds.Double:
            return "double"
        return None

    def _is_writable(self, node_id: ua.NodeId) -> bool:
        """判断目标节点当前是否具备写入权限。Args: node_id。"""
        attributes = (
            ua.AttributeIds.AccessLevel,
            ua.AttributeIds.UserAccessLevel,
        )
        return all(
            _has_current_write(self._read_attribute(node_id, attribute))
            for attribute in attributes
        )


def _has_current_write(value: ua.DataValue) -> bool:
    """判断访问级别属性值是否包含写入权限位。Args: value。"""
    if value.StatusCode is None or not value.StatusCode.is_good():
        return False
    flags = value.Value.Value if value.Value is not None else None
    return isinstance(flags, int) and bool(flags & CURRENT_WRITE_MASK)

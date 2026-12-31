"""提供 OPC UA 写值节点变体类型解析与边界校验收敛能力。"""

import math
from typing import cast

from asyncua import Node, ua

from collector_server.apps.collect.drivers.base import WriteRejected

_INT_BOUNDS: dict[ua.VariantType, tuple[int, int]] = {  # 整数变体值域表
    ua.VariantType.SByte: (-128, 127),
    ua.VariantType.Byte: (0, 255),
    ua.VariantType.Int16: (-(1 << 15), (1 << 15) - 1),
    ua.VariantType.UInt16: (0, (1 << 16) - 1),
    ua.VariantType.Int32: (-(1 << 31), (1 << 31) - 1),
    ua.VariantType.UInt32: (0, (1 << 32) - 1),
    ua.VariantType.Int64: (-(1 << 63), (1 << 63) - 1),
    ua.VariantType.UInt64: (0, (1 << 64) - 1),
}
_FLOAT32_MAX = 3.4028234663852886e38  # 单精度浮点最大有限绝对值
_ABSTRACT_VARIANT_TYPES = frozenset(  # 抽象或空变体类型集合
    {ua.VariantType.Variant, ua.VariantType.Null}
)


async def resolve_variant_type(node: Node) -> ua.VariantType | None:
    """读取节点声明的 OPC UA 变体类型，抽象或无法归约时返回空。

    Args: node。
    """
    try:
        variant_type = await node.read_data_type_as_variant_type()
    except ua.UaStatusCodeError:
        raise
    except (ua.UaError, ValueError):
        return None
    if variant_type in _ABSTRACT_VARIANT_TYPES:
        return None
    return variant_type


def _is_empty_array(value: object) -> bool:
    """判断写值是否为空列表或空元组。

    Args: value。
    """
    if not isinstance(value, (list, tuple)):
        return False
    return not cast("list[object] | tuple[object, ...]", value)


def build_write_value(
    value: object, variant_type: ua.VariantType | None
) -> object:
    """按目标变体类型校验并构造待下发的 OPC UA 写值载荷。

    Args: value, variant_type。
    """
    if variant_type is None:
        if _is_empty_array(value):
            raise WriteRejected("无法推断空数组的 OPC UA 数据类型")
        return value
    coerced = _coerce_value(value, variant_type)
    try:
        return ua.Variant(coerced, variant_type)
    except (ua.UaError, TypeError, ValueError) as error:
        raise WriteRejected("写值无法编码为目标 OPC UA 类型") from error


def _coerce_value(value: object, variant_type: ua.VariantType) -> object:
    """递归校验并转换标量或数组写值以匹配目标变体类型。

    Args: value, variant_type。
    """
    if isinstance(value, (list, tuple)):
        items = cast("list[object] | tuple[object, ...]", value)
        return [_coerce_value(item, variant_type) for item in items]
    return _coerce_scalar(value, variant_type)


def _coerce_scalar(value: object, variant_type: ua.VariantType) -> object:
    """校验并转换单个标量写值以匹配具体变体类型。

    Args: value, variant_type。
    """
    bounds = _INT_BOUNDS.get(variant_type)
    if bounds is not None:
        return _coerce_int(value, bounds[0], bounds[1])
    if variant_type in (ua.VariantType.Float, ua.VariantType.Double):
        return _coerce_float(
            value, is_single=(variant_type == ua.VariantType.Float)
        )
    if variant_type == ua.VariantType.Boolean:
        if not isinstance(value, bool):
            raise WriteRejected("布尔节点仅接受布尔写值")
        return value
    if variant_type in (ua.VariantType.String, ua.VariantType.XmlElement):
        if not isinstance(value, str):
            raise WriteRejected("字符串节点仅接受文本写值")
        return value
    if variant_type == ua.VariantType.ByteString:
        if not isinstance(value, bytes):
            raise WriteRejected("字节串节点仅接受字节写值")
        return value
    return value


def _coerce_int(value: object, minimum: int, maximum: int) -> int:
    """校验整数类型及目标整数位宽值域。

    Args: value, minimum, maximum。
    """
    if isinstance(value, bool) or not isinstance(value, int):
        raise WriteRejected("整数节点仅接受整数写值")
    if not minimum <= value <= maximum:
        raise WriteRejected("写值超出目标整数节点的值域范围")
    return value


def _coerce_float(value: object, *, is_single: bool) -> float:
    """校验并转换浮点写值，必要时限制在单精度有限值域内。

    Args: value, is_single。
    """
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise WriteRejected("浮点节点仅接受数值写值")
    try:
        real = float(value)
    except OverflowError as error:
        raise WriteRejected("写值超出浮点表示范围") from error
    if not math.isfinite(real):
        raise WriteRejected("浮点节点不接受非有限数值")
    if is_single and abs(real) > _FLOAT32_MAX:
        raise WriteRejected("写值超出单精度浮点表示范围")
    return real

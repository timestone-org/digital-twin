"""提供节点数据类型映射、默认值与数值校验转换能力。"""

from math import isfinite
from typing import Literal, cast, get_args

from asyncua import ua

from opcua_server.apps.instance.errors import NodeValueRejected

DataTypeName = Literal[
    "boolean",
    "int32",
    "int64",
    "float",
    "double",
    "string",
    "byte_string",
]

DATA_TYPE_NAMES: tuple[str, ...] = get_args(DataTypeName)  # 支持的数据类型名

VARIANT_TYPES: dict[str, ua.VariantType] = {  # 协议值类型映射
    "boolean": ua.VariantType.Boolean,
    "int32": ua.VariantType.Int32,
    "int64": ua.VariantType.Int64,
    "float": ua.VariantType.Float,
    "double": ua.VariantType.Double,
    "string": ua.VariantType.String,
    "byte_string": ua.VariantType.ByteString,
}

INTEGER_RANGES: dict[str, tuple[int, int]] = {  # 整数取值范围
    "int32": (-(2**31), 2**31 - 1),
    "int64": (-(2**63), 2**63 - 1),
}

FLOAT32_MAX = 3.4028234663852886e38  # 单精度浮点上限

DEFAULT_VALUES: dict[str, object] = {  # 各类型默认值
    "boolean": False,
    "int32": 0,
    "int64": 0,
    "float": 0.0,
    "double": 0.0,
    "string": "",
    "byte_string": b"",
}


def variant_type(data_type: str) -> ua.VariantType:
    """返回数据类型对应的协议值类型，未知类型时报错。Args: data_type。"""
    found = VARIANT_TYPES.get(data_type)
    if found is None:
        raise NodeValueRejected(f"不支持的数据类型：{data_type}")
    return found


def default_value(data_type: str) -> object:
    """返回指定数据类型的默认值，未知类型时报错。Args: data_type。"""
    if data_type not in VARIANT_TYPES:
        raise NodeValueRejected(f"不支持的数据类型：{data_type}")
    return DEFAULT_VALUES[data_type]


def coerce(value: object, data_type: str) -> object:
    """按目标数据类型校验并转换输入值，不合法时报错。Args: value, data_type。"""
    if data_type not in VARIANT_TYPES:
        raise NodeValueRejected(f"不支持的数据类型：{data_type}")
    if value is None:
        raise NodeValueRejected("节点值不接受 null，请给出该类型的具体取值")
    if data_type in INTEGER_RANGES:
        return _coerce_integer(value, data_type)
    if data_type in ("float", "double"):
        return _coerce_real(value, data_type)
    if data_type == "boolean":
        return _coerce_boolean(value)
    if data_type == "string":
        return _coerce_string(value)
    return _coerce_bytes(value)


def require_finite_json(value: object) -> None:
    """校验输入数据各层级均不包含非有限浮点值。Args: value。"""
    pending = [value]
    while pending:
        current = pending.pop()
        if isinstance(current, float) and not isfinite(current):
            raise NodeValueRejected("节点值只接受有限数值")
        if isinstance(current, dict):
            pending.extend(cast(dict[str, object], current).values())
        elif isinstance(current, list | tuple):
            pending.extend(cast(list[object] | tuple[object, ...], current))


def json_safe_value(value: object) -> object:
    """将运行时值转换为可安全序列化为 JSON 的表示。Args: value。"""
    if isinstance(value, bytes | bytearray):
        return bytes(value).decode("utf-8", errors="replace")
    if isinstance(value, list):
        return [json_safe_value(item) for item in cast(list[object], value)]
    if isinstance(value, tuple):
        return [
            json_safe_value(item) for item in cast(tuple[object, ...], value)
        ]
    if isinstance(value, dict):
        return {
            key: json_safe_value(item)
            for key, item in cast(dict[object, object], value).items()
        }
    return value


def _coerce_integer(value: object, data_type: str) -> int:
    """校验整数取值类型与范围。Args: value, data_type。"""
    if isinstance(value, bool) or not isinstance(value, int):
        raise NodeValueRejected(f"{data_type} 只接受整数")
    low, high = INTEGER_RANGES[data_type]
    if not low <= value <= high:
        raise NodeValueRejected(
            f"{data_type} 的取值范围是 [{low}, {high}]，收到 {value}"
        )
    return value


def _coerce_real(value: object, data_type: str) -> float:
    """校验浮点取值类型、有限性与范围。Args: value, data_type。"""
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise NodeValueRejected(f"{data_type} 只接受数值")
    try:
        real = float(value)
    except OverflowError as error:
        raise NodeValueRejected(f"{data_type} 的取值超出范围") from error
    if not isfinite(real):
        raise NodeValueRejected(f"{data_type} 只接受有限数值")
    if data_type == "float" and abs(real) > FLOAT32_MAX:
        raise NodeValueRejected("float 的取值超出 Float32 范围")
    return real


def _coerce_boolean(value: object) -> bool:
    """校验布尔取值。Args: value。"""
    if not isinstance(value, bool):
        raise NodeValueRejected("boolean 只接受 true 或 false")
    return value


def _coerce_string(value: object) -> str:
    """校验字符串取值。Args: value。"""
    if not isinstance(value, str):
        raise NodeValueRejected("string 只接受字符串")
    return value


def _coerce_bytes(value: object) -> bytes:
    """校验并转换字节串取值。Args: value。"""
    if isinstance(value, bytes):
        return value
    if isinstance(value, str):
        return value.encode("utf-8")
    raise NodeValueRejected("byte_string 只接受字节串或字符串")

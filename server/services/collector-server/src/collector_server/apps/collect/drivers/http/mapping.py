"""提供 JSON Pointer 路径解析与点位标量类型转换能力。"""

import math
import re

from pydantic import JsonValue

from collectwire import DataType
from collectwire.http import validate_http_pointer

_ARRAY_INDEX = re.compile(r"^(0|[1-9][0-9]*)$")  # 数组索引正则
_INTEGER = re.compile(r"^[+-]?[0-9]+$")  # 整数文本正则
MAX_SAFE_INTEGER = 9_007_199_254_740_991  # 最大安全整数上限


def compile_pointer(address: str) -> tuple[str, ...]:
    """校验并预编译 JSON Pointer 路径令牌元组。

    Args: address。
    """
    validate_http_pointer(address)
    if address == "$":
        return ()
    return tuple(
        encoded.replace("~1", "/").replace("~0", "~")
        for encoded in address[1:].split("/")
    )


def resolve_compiled_pointer(
    document: JsonValue, tokens: tuple[str, ...]
) -> JsonValue:
    """按预编译的路径令牌提取 JSON 文档中的值。

    Args: document, tokens。
    """
    current = document
    for token in tokens:
        if isinstance(current, dict) and token in current:
            current = current[token]
        elif isinstance(current, list) and _ARRAY_INDEX.fullmatch(token):
            index = int(token)
            if index >= len(current):
                raise ValueError("JSON 数组索引不存在")
            current = current[index]
        else:
            raise ValueError("JSON 路径不存在")
    return current


def resolve_pointer(document: JsonValue, address: str) -> JsonValue:
    """按路径定位并提取 JSON 文档中的值。

    Args: document, address。
    """
    return resolve_compiled_pointer(document, compile_pointer(address))


def convert_value(value: JsonValue, data_type: DataType | None) -> object:
    """将 JSON 标量转换为点位声明的数据类型。

    Args: value, data_type。
    """
    if value is None or isinstance(value, (dict, list)):
        raise ValueError("HTTP 点位必须是非空标量")
    if data_type == "bool":
        return _boolean(value)
    if data_type == "int":
        return _integer(value)
    if data_type == "float":
        return _float(value)
    if data_type == "string":
        if isinstance(value, str):
            return value
        if isinstance(value, int) and not isinstance(value, bool):
            return str(value)
        raise ValueError("HTTP 字符串点位只接受字符串或整数")
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("HTTP 点位数值不是有限值")
    return value


def _boolean(value: object) -> bool:
    """将标量值转换为布尔值。

    Args: value。
    """
    if isinstance(value, bool):
        return value
    if value in (0, 1, "0", "1"):
        return value in (1, "1")
    if isinstance(value, str) and value.casefold() in ("true", "false"):
        return value.casefold() == "true"
    raise ValueError("HTTP 点位不是布尔值")


def _integer(value: object) -> int:
    """将标量值转换为安全范围内的整数。

    Args: value。
    """
    if isinstance(value, int) and not isinstance(value, bool):
        result = value
    elif isinstance(value, str) and _INTEGER.fullmatch(value):
        result = int(value)
    else:
        raise ValueError("HTTP 点位不是整数")
    if abs(result) > MAX_SAFE_INTEGER:
        raise ValueError("HTTP 大整数点位应使用字符串类型")
    return result


def _float(value: object) -> float:
    """将标量值转换为有限浮点数。

    Args: value。
    """
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ValueError("HTTP 点位不是数值")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError("HTTP 点位数值不是有限值")
    return result

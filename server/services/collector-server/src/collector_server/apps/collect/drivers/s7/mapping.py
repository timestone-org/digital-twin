"""西门子 S7 原始字节与协议无关 Python 值之间的解码映射（大端序）。

未来扩展写值时，可在本模块对称增补 `encode_value(point, value) -> bytes`
并复用相同的类型宽度与边界定义，无需修改上层会话与命令总线。
"""

import math
import struct

from collector_server.apps.collect.drivers.s7.address import S7Point

_SCALAR_FORMATS: dict[str, str] = {
    "int8": ">b",
    "uint8": ">B",
    "int16": ">h",
    "uint16": ">H",
    "int32": ">i",
    "uint32": ">I",
    "float32": ">f",
    "float64": ">d",
    "time": ">i",
}


def decode_value(
    point: S7Point, raw: bytes | bytearray, start: int
) -> bool | int | float | str:
    """按西门子大端字节序从读取缓冲区解码单个点位值。

    Args: point, raw, start（点位在 raw 中的相对字节偏移）。
    """
    if start < 0 or start + point.byte_size > len(raw):
        raise ValueError("S7 响应字节长度不足")
    if point.kind == "bool":
        bit = point.bit_offset if point.bit_offset is not None else 0
        return bool(raw[start] & (1 << bit))
    if point.kind == "string":
        return _decode_s7_string(raw, start, point.str_length or 0)
    if point.kind == "char":
        return _decode_char_array(raw, start, point.str_length or 0)
    fmt = _SCALAR_FORMATS[point.kind]
    value = struct.unpack_from(fmt, raw, start)[0]
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("S7 浮点值不是有限数")
        return float(value)
    return int(value)


def _decode_s7_string(
    raw: bytes | bytearray, start: int, declared_len: int
) -> str:
    max_len = raw[start]
    actual_len = raw[start + 1]
    if actual_len > declared_len or (max_len > 0 and actual_len > max_len):
        raise ValueError("S7 STRING 头部长度字段越界")
    payload = bytes(raw[start + 2 : start + 2 + actual_len])
    try:
        return payload.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ValueError("S7 STRING 包含无效 UTF-8 字节") from error


def _decode_char_array(
    raw: bytes | bytearray, start: int, declared_len: int
) -> str:
    payload = bytes(raw[start : start + declared_len]).rstrip(b"\x00")
    try:
        return payload.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ValueError("S7 CHAR 数组包含无效 UTF-8 字节") from error

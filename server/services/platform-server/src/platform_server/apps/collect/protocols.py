"""定义采集协议、读取模式与数据类型的枚举集合及收窄工具。"""

from typing import Literal, get_args

from collectwire import DataType

Protocol = Literal["http", "modbus_tcp", "opcua", "s7"]
ReadableProtocol = Protocol

PROTOCOLS: tuple[str, ...] = tuple(sorted(get_args(Protocol)))  # 支持的协议列表

ReadMode = Literal["poll", "subscribe"]

# 支持的读取模式列表
READ_MODES: tuple[str, ...] = tuple(sorted(get_args(ReadMode)))


def sql_values(values: tuple[str, ...]) -> str:
    """将取值集合渲染为 SQL 字面量列表。

    Args: values。
    """
    return ", ".join(f"'{value}'" for value in values)


class UnknownLiteral(ValueError):
    """表示取值不在允许的闭合集合内。"""


def as_protocol(value: str) -> Protocol:
    """将字符串收窄为协议字面量。

    Args: value。
    """
    if value not in PROTOCOLS:
        raise UnknownLiteral(f"未知协议：{value!r}")
    if value == "modbus_tcp":
        return "modbus_tcp"
    if value == "http":
        return "http"
    if value == "s7":
        return "s7"
    return "opcua"


def as_read_mode(value: str) -> ReadMode:
    """将字符串收窄为读取模式字面量。

    Args: value。
    """
    if value == "poll":
        return "poll"
    if value == "subscribe":
        return "subscribe"
    raise UnknownLiteral(f"未知读取模式：{value!r}")


def as_data_type(value: str) -> DataType:
    """将字符串收窄为数据类型字面量。

    Args: value。
    """
    for known in ("bool", "float", "int", "string"):
        if value == known:
            return known
    raise UnknownLiteral(f"未知数据类型：{value!r}")

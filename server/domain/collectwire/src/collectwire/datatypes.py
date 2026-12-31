"""定义跨服务共享的点位值类型字面量契约。"""

from typing import Literal

DataType = Literal["bool", "float", "int", "string"]  # 协议无关点位值类型

# 允许的点位值类型列表
DATA_TYPES: tuple[DataType, ...] = ("bool", "float", "int", "string")

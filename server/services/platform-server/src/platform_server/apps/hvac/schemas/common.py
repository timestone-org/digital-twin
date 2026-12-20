"""定义暖通模块对外数据模型的共用基类与字段类型。"""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    PlainSerializer,
    StringConstraints,
    WithJsonSchema,
)

from lib.utils.timeutils import format_rfc3339

# UTC 时间输出字段类型
Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

# 带时区的入参时间字段类型
UtcIn = Annotated[
    AwareDatetime,
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

# 字符串序列化的精确小数字段类型
ExactDecimal = Annotated[
    Decimal,
    PlainSerializer(str, return_type=str),
    WithJsonSchema({"type": "string"}),
]

# 名称与编号类文本字段类型
Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
]


class InputModel(BaseModel):
    """全部请求模型的共用基类。"""

    model_config = ConfigDict(extra="forbid")


class OutputModel(BaseModel):
    """全部响应模型的共用基类。"""

    model_config = ConfigDict(from_attributes=True)


class WorkshopRef(OutputModel):
    """车间精简引用模型。"""

    id: uuid.UUID
    name: str


class RoomRef(OutputModel):
    """房间精简引用模型。"""

    id: uuid.UUID
    name: str

"""定义实例模块对外模型的公共基类与字段类型。"""

from datetime import datetime
from typing import Annotated

from pydantic import (
    BaseModel,
    ConfigDict,
    PlainSerializer,
    StringConstraints,
    WithJsonSchema,
)

from lib.utils.timeutils import format_rfc3339

Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

Trimmed = Annotated[str, StringConstraints(strip_whitespace=True)]


class InputModel(BaseModel):
    """表示请求体模型的公共基类。"""

    model_config = ConfigDict(extra="forbid")


class OutputModel(BaseModel):
    """表示响应体模型的公共基类。"""

    model_config = ConfigDict(from_attributes=True)

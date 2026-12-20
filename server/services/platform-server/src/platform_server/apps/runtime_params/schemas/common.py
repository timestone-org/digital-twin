"""运行参数接口模型的公共基类与字段类型定义。"""

from datetime import datetime
from typing import Annotated

from pydantic import (
    BaseModel,
    ConfigDict,
    PlainSerializer,
    WithJsonSchema,
)

from lib.utils.timeutils import format_rfc3339

# UTC RFC3339 时间戳类型
Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]


class InputModel(BaseModel):
    """请求体模型基类。"""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class OutputModel(BaseModel):
    """响应体模型基类。"""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

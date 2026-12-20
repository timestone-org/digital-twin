"""提供对外数据模型的共用基类与通用字段类型。"""

from datetime import datetime
from typing import Annotated

from pydantic import (
    BaseModel,
    BeforeValidator,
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


def _reject_null(value: object) -> object:
    """校验字段值非空。Args: value。"""
    if value is None:
        raise ValueError("不能为 null；不改这个字段就别传它")
    return value


NotNull = BeforeValidator(_reject_null)


class InputModel(BaseModel):
    """请求体模型的共用基类。"""

    model_config = ConfigDict(extra="forbid")


class OutputModel(BaseModel):
    """响应体模型的共用基类。"""

    model_config = ConfigDict(from_attributes=True)

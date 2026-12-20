"""定义助手与知识库共用的非敏感运行参数模型。"""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    WithJsonSchema,
)

from lib.utils.timeutils import format_rfc3339

Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

Value = StrictBool | StrictInt | StrictFloat | StrictStr
Section = Literal["assistant", "knowledge"]


class Changes(BaseModel):
    """表示运行参数更新请求体。"""

    model_config = ConfigDict(extra="forbid")
    values: dict[str, Value] = Field(min_length=1, max_length=64)


class Override(BaseModel):
    """表示单项运行参数的覆盖记录元数据。"""

    value: Value
    previous: Value
    actor: str
    username: str | None
    time: datetime


class Item(BaseModel):
    """表示对外返回的单项运行参数视图。"""

    section: Section
    key: str
    label: str
    hint: str
    unit: str
    minimum: float
    maximum: float
    step: float
    kind: Literal["int", "float", "switch", "text"]
    env_name: str
    write_code: str
    tier: Literal["restart"] = "restart"
    danger: None = None
    default_value: Value
    value: Value
    previous_value: Value | None
    is_overridden: bool
    updated_by: str | None
    updated_by_name: str | None
    updated_at: Utc | None

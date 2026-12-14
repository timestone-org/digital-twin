"""助手与知识库共用的非敏感运行参数模型。"""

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
    """运行参数写请求体。"""

    model_config = ConfigDict(extra="forbid")
    values: dict[str, Value] = Field(min_length=1, max_length=64)


class Override(BaseModel):
    """持久化在 JSONB 快照内的单项覆盖元数据。"""

    value: Value
    previous: Value
    actor: str
    username: str | None
    time: datetime


class Item(BaseModel):
    """单项运行参数对外形态（与前端 RuntimeParamItemWire 对齐）。"""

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

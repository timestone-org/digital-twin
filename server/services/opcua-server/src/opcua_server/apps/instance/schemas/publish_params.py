"""定义值推送参数的请求与响应模型。"""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, StrictInt

from opcua_server.apps.instance.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)


class PublishPatch(InputModel):
    """表示值推送参数的修改请求。"""

    values: dict[str, StrictInt] = Field(min_length=1, max_length=2)


class PublishOverride(BaseModel):
    """表示单项值推送参数的覆盖记录。"""

    value: StrictInt
    previous: StrictInt
    actor: str
    username: str | None
    time: datetime


class PublishParamOut(OutputModel):
    """表示单项值推送参数的对外信息。"""

    section: Literal["opcua"] = "opcua"
    key: str
    label: str
    env_name: str
    write_code: Literal["opcua:manage"] = "opcua:manage"
    kind: Literal["int"] = "int"
    unit: str
    step: int = 1
    minimum: int
    maximum: int
    tier: Literal["instant"] = "instant"
    danger: None = None
    hint: str
    value: int
    default_value: int
    previous_value: int | None
    is_overridden: bool
    updated_at: Utc | None
    updated_by: str | None
    updated_by_name: str | None

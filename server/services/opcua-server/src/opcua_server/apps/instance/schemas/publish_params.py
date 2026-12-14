"""OPC UA 值推送运行参数入参与出参模型。"""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, StrictInt

from opcua_server.apps.instance.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)


class PublishPatch(InputModel):
    """值推送参数修改请求体。"""

    values: dict[str, StrictInt] = Field(min_length=1, max_length=2)


class PublishOverride(BaseModel):
    """持久化在 JSONB 快照内的单项覆盖元数据。"""

    value: StrictInt
    previous: StrictInt
    actor: str
    username: str | None
    time: datetime


class PublishParamOut(OutputModel):
    """单项推送参数对外形态（与前端 RuntimeParamItemWire 对齐）。"""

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

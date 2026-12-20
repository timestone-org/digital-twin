"""模型供应商对外模型的共用基类与字段类型。"""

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

# UTC RFC3339 时间字段类型
Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

# 供应商名称字段类型
ProviderName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
]
# 端点基础地址字段类型
BaseUrl = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=6,
        max_length=512,
        pattern=r"^(https?|wss?)://[^\s/]+",
    ),
]
# 模型代号字段类型
ModelName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)
]
# 备注文本字段类型
Notes = Annotated[str, StringConstraints(max_length=2_000)]


class InputModel(BaseModel):
    """全部请求体的基类。"""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class OutputModel(BaseModel):
    """全部响应体的基类。"""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

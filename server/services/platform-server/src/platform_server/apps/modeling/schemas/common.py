"""建模面对外模型的共用基类与通用字段类型。

时间统一为 RFC3339 UTC 格式，入参拒绝未声明的额外字段。
"""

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


def normalize_search(value: object) -> object:
    """规整检索文本，去除首尾空白并将空串转换为空值。

    Args: value。
    """
    if isinstance(value, str):
        return value.strip() or None
    return value


SearchText = Annotated[str | None, BeforeValidator(normalize_search)]

# RFC3339 UTC 时间字段类型
Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

# 流水线编码字段类型
PipelineCode = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$",
    ),
]
# 公式标识字段类型
FormulaCode = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=64,
        pattern=r"^[^\s@'\"(),.:{}\[\]]+$",
    ),
]
# 展示名称字段类型
Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)
]
Note = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=512)
]


class InputModel(BaseModel):
    """全部请求体的基类。"""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class OutputModel(BaseModel):
    """全部响应体的基类。"""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

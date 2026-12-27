"""定义 AI 服务各模块对外模型共用的 UTC 时间字段类型。"""

from datetime import datetime
from typing import Annotated

from pydantic import PlainSerializer, WithJsonSchema

from lib.utils.timeutils import format_rfc3339

Utc = Annotated[  # UTC RFC3339 时间字段类型
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

__all__ = ["Utc"]

"""定义台账接口共用的数据模型基类与约束字段类型。"""

from datetime import datetime
from typing import Annotated, ClassVar, Self

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    PlainSerializer,
    StringConstraints,
    WithJsonSchema,
    model_validator,
)

from lib.utils.timeutils import format_rfc3339, to_utc
from platform_server.apps.dataset.models import KEY_PATTERN

# UTC 时间字段（按 RFC3339 规范序列化）
Utc = Annotated[
    datetime,
    AfterValidator(to_utc),
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

# 显示名称（如台账名与列名）
Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
]
# 台账唯一编码
TableCode = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$",
    ),
]
# 列唯一标识键
ColumnKey = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=64,
        pattern=KEY_PATTERN,
    ),
]
# 备注类非空自由文本
Note = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)
]
# 计量单位文本
Unit = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)
]
# 点位唯一标识文本
NodeKey = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=3, max_length=256)
]


class InputModel(BaseModel):
    """所有台账请求体的基础模型。"""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class UpdateModel(InputModel):
    """部分更新请求体的基础模型，禁止对非空字段显式置空。"""

    # 不允许置空的字段名集合
    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset()

    @model_validator(mode="after")
    def check_nulls_target_nullable_fields(self) -> Self:
        """校验请求中显式置空的字段是否允许为空。"""
        offenders = sorted(
            name
            for name in self.model_fields_set & self.NON_NULLABLE
            if getattr(self, name) is None
        )
        if offenders:
            raise ValueError(f"这些字段不接受 null：{'、'.join(offenders)}")
        return self


class OutputModel(BaseModel):
    """所有台账响应体的基础模型。"""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

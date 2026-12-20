"""定义采集对外模型的共用基类与约束字段类型。"""

from datetime import datetime
from typing import Annotated, ClassVar, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    PlainSerializer,
    StringConstraints,
    WithJsonSchema,
    model_validator,
)

from lib.utils.timeutils import format_rfc3339

# RFC3339 UTC 时间类型
Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

# 显示名称
Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
]
# 数据源编码
Code = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$",
    ),
]
# 点位编码
PointCode = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=64,
        pattern=r"^[\x21-\x39\x3b-\x7e]+$",
    ),
]
# 协议寻址串
Address = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)
]
# 备注文本
Note = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)
]
# 点位唯一标识
NodeKey = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=3, max_length=256)
]


MAX_INT4 = 2_147_483_647  # 32 位有符号整型上限


class InputModel(BaseModel):
    """请求体模型的共用基类。"""

    model_config = ConfigDict(
        extra="forbid", populate_by_name=True, allow_inf_nan=False
    )


class UpdateModel(InputModel):
    """部分更新请求体模型的共用基类。"""

    # 不允许置空的字段名集合
    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset()

    @model_validator(mode="after")
    def check_nulls_target_nullable_fields(self) -> Self:
        """校验非空字段未传入显式 null。"""
        offenders = sorted(
            name
            for name in self.model_fields_set & self.NON_NULLABLE
            if getattr(self, name) is None
        )
        if offenders:
            raise ValueError(f"这些字段不接受 null：{'、'.join(offenders)}")
        return self


class OutputModel(BaseModel):
    """响应体模型的共用基类。"""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

"""定义 AI 服务各模块共用的对外模型基类与 UTC 时间字段类型。"""

from datetime import datetime
from typing import Annotated, ClassVar, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    PlainSerializer,
    WithJsonSchema,
    model_validator,
)

from lib.utils.timeutils import format_rfc3339

Utc = Annotated[  # UTC RFC3339 时间字段类型
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]


class InputModel(BaseModel):
    """对外请求体模型的共用基类，拒绝未知字段。"""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class UpdateModel(InputModel):
    """部分更新请求体基类，拒绝向非空字段显式传入空值。"""

    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset()  # 不接受空值的字段集合

    @model_validator(mode="after")
    def check_nulls_target_nullable_fields(self) -> Self:
        """校验显式传入的空值仅作用于可空字段。"""
        offenders = sorted(
            name
            for name in self.model_fields_set & self.NON_NULLABLE
            if getattr(self, name) is None
        )
        if offenders:
            raise ValueError(f"这些字段不接受 null：{'、'.join(offenders)}")
        return self


class OutputModel(BaseModel):
    """对外响应体模型的共用基类，支持从对象属性构建。"""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)


__all__ = ["InputModel", "OutputModel", "UpdateModel", "Utc"]

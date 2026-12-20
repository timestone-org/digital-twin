"""定义会话域对外模型的共用基类与时间字段类型。"""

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

Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]


class InputModel(BaseModel):
    """会话域全部请求体模型的基类。"""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class UpdateModel(InputModel):
    """会话域 PATCH 更新请求体基类，拒绝非空字段的显式 null。"""

    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset()  # 不允许置空的字段集合

    @model_validator(mode="after")
    def check_nulls_target_nullable_fields(self) -> Self:
        """校验显式传入的 null 仅作用于可空字段。"""
        offenders = sorted(
            name
            for name in self.model_fields_set & self.NON_NULLABLE
            if getattr(self, name) is None
        )
        if offenders:
            raise ValueError(f"这些字段不接受 null：{'、'.join(offenders)}")
        return self


class OutputModel(BaseModel):
    """会话域全部响应体模型的基类。"""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

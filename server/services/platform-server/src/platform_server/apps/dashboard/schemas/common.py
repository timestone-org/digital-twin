"""提供大屏接口模型的共用基类与字段约束定义。"""

import math
from datetime import datetime
from typing import Annotated, ClassVar, Self, cast

from pydantic import (
    BaseModel,
    ConfigDict,
    PlainSerializer,
    StringConstraints,
    WithJsonSchema,
    model_validator,
)

from lib.utils.timeutils import format_rfc3339

# RFC3339 UTC 时间字段
Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

# 名称标签文本字段
Label = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
]
# 稳定 ASCII 标识键字段
StableKey = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    ),
]
ModuleType = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=64,
        pattern=r"^[a-z][a-z0-9-]*$",
    ),
]
# 数据绑定槽键字段
FieldKey = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=128,
        pattern=r"^[a-z][A-Za-z0-9_]*(\[\d+\]\.[a-z][A-Za-z0-9_]*)?$",
    ),
]
# 点位唯一标识字段
NodeKey = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=3, max_length=256)
]


def reject_non_finite_json(value: object) -> None:
    """拒绝嵌套 JSON 值中的非有限浮点数。Args: value。"""
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("数值必须为有限实数，禁止 NaN 或 Infinity")
    if isinstance(value, dict):
        for item in cast(dict[object, object], value).values():
            reject_non_finite_json(item)
    elif isinstance(value, (list, tuple)):
        for item in cast(list[object] | tuple[object, ...], value):
            reject_non_finite_json(item)


class InputModel(BaseModel):
    """定义所有请求体模型的共用基类。"""

    model_config = ConfigDict(
        extra="forbid", populate_by_name=True, allow_inf_nan=False
    )


class UpdateModel(InputModel):
    """定义局部更新请求体的共用基类。"""

    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset()  # 禁止显式置空的字段

    @model_validator(mode="after")
    def check_nulls_target_nullable_fields(self) -> Self:
        """拒绝向不可空字段显式传入空值。"""
        offenders = sorted(
            name
            for name in self.model_fields_set & self.NON_NULLABLE
            if getattr(self, name) is None
        )
        if offenders:
            raise ValueError(f"这些字段不接受 null：{'、'.join(offenders)}")
        return self


class OutputModel(BaseModel):
    """定义所有响应体模型的共用基类。"""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

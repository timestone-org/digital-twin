"""定义素材对外模型的共用基类与校验字段类型。"""

import math
from collections.abc import Sequence
from datetime import datetime
from typing import Annotated, cast

from pydantic import (
    BaseModel,
    ConfigDict,
    PlainSerializer,
    StringConstraints,
    WithJsonSchema,
)

from lib.utils.timeutils import format_rfc3339

# RFC3339 UTC 时间字段类型
Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

# 素材显示名字段类型
AssetName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)
]
# MIME 内容类型字段类型
ContentType = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=3,
        max_length=128,
        pattern=r"^[a-z]+/[A-Za-z0-9.+-]+$",
    ),
]
# 素材类型标识字段类型
AssetKind = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=32, pattern=r"^[a-z]+$"
    ),
]


def ensure_unique_keys(keys: Sequence[str], label: str) -> None:
    """校验标识序列无重复项。

    Args: keys, label。
    """
    seen: set[str] = set()
    for item in keys:
        if item in seen:
            raise ValueError(f"{label}标识重复：{item}")
        seen.add(item)


def reject_non_finite_values(value: object) -> None:
    """校验值中不包含 NaN 或 Infinity 浮点数。Args: value。"""
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("数值必须为有限实数，禁止 NaN 或 Infinity")
    if isinstance(value, dict):
        for item in cast(dict[object, object], value).values():
            reject_non_finite_values(item)
    elif isinstance(value, (list, tuple)):
        for item in cast(list[object] | tuple[object, ...], value):
            reject_non_finite_values(item)


class InputModel(BaseModel):
    """提供请求体模型的共用基类。"""

    model_config = ConfigDict(
        extra="forbid", populate_by_name=True, allow_inf_nan=False
    )


class OutputModel(BaseModel):
    """提供响应体模型的共用基类。"""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

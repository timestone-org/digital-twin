"""对外模型的共用基类与字段类型。

时间一律 RFC3339 UTC 毫秒带 Z；入参一律 `extra="forbid"`——多带一个字段就拒绝，
免得客户端以为某个拼错的字段生效了。
"""

import math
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

# ⚠ `WithJsonSchema` 不能省：PlainSerializer 会把 openapi 里的类型压成裸
# `string`，前端由它生成的类型于是丢掉时间语义，而两侧都不会报错。
Utc = Annotated[
    datetime,
    PlainSerializer(format_rfc3339, return_type=str),
    WithJsonSchema({"type": "string", "format": "date-time"}),
]

# 素材名可能是中文，故只限长度不限字符集
AssetName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)
]
# 内容类型：MIME 形状，白名单另在 kinds.py 里逐类比对
ContentType = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=3,
        max_length=128,
        pattern=r"^[a-z]+/[A-Za-z0-9.+-]+$",
    ),
]
AssetKind = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=32, pattern=r"^[a-z]+$"
    ),
]


def reject_non_finite_values(value: object) -> None:
    """递归拦截任意嵌套结构中的 NaN/Infinity 浮点数。Args: value。"""
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("数值必须为有限实数，禁止 NaN 或 Infinity")
    if isinstance(value, dict):
        for item in cast(dict[object, object], value).values():
            reject_non_finite_values(item)
    elif isinstance(value, (list, tuple)):
        for item in cast(list[object] | tuple[object, ...], value):
            reject_non_finite_values(item)


class InputModel(BaseModel):
    """全部请求体的基类。"""

    model_config = ConfigDict(
        extra="forbid", populate_by_name=True, allow_inf_nan=False
    )


class OutputModel(BaseModel):
    """全部响应体的基类。"""

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

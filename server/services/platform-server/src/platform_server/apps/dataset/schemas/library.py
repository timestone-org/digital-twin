"""定义台账公式库的请求与响应数据模型。"""

import uuid
from typing import Any, Literal

from pydantic import ConfigDict, Field

from platform_server.apps.dataset.models import (
    DEFAULT_CATEGORY,
    MAX_CATEGORY_LENGTH,
    MAX_FORMULA_LENGTH,
    MAX_FX_PARAMS,
)
from platform_server.apps.dataset.schemas.common import (
    ColumnKey,
    InputModel,
    Label,
    Note,
    OutputModel,
    UpdateModel,
    Utc,
)

# 公式形参种类
FormulaParamKind = Literal["column", "value"]
MAX_PARAM_LABEL = 64  # 形参显示名最大长度
MAX_PARAM_HINT = 128  # 形参提示语最大长度


class FormulaParamIn(InputModel):
    """公式形参请求模型。"""

    name: ColumnKey
    kind: FormulaParamKind = "column"
    # 形参显示名称
    label: str = Field(default="", max_length=MAX_PARAM_LABEL)
    hint: str = Field(default="", max_length=MAX_PARAM_HINT)
    # 形参默认值
    default: Any = None


class FormulaParamSpec(FormulaParamIn):
    """公式形参响应模型。"""

    model_config = ConfigDict(
        extra="ignore", from_attributes=True, populate_by_name=True
    )


class FormulaDefOut(OutputModel):
    """库公式详情响应模型。"""

    id: uuid.UUID
    code: str
    name: str
    category: str
    expression: str
    params: list[FormulaParamSpec]
    description: str | None
    # 是否为内置预设公式
    is_builtin: bool
    # 是否处于启用状态
    is_enabled: bool
    # 对外展示的公式签名文本
    signature: str
    created_at: Utc
    updated_at: Utc


class FormulaUsageOut(OutputModel):
    """库公式被台账列引用的明细模型。"""

    table_id: uuid.UUID
    table_code: str
    table_name: str
    column_id: uuid.UUID
    column_key: str
    column_name: str
    formula: str
    # 是否为直接引用
    is_direct: bool


class FormulaDefWithUsagesOut(FormulaDefOut):
    """库公式更新响应模型，附带受影响的引用列表。"""

    usages: list[FormulaUsageOut]


class FormulaCreateIn(InputModel):
    """新建库公式请求模型。"""

    code: ColumnKey
    name: Label
    category: str = Field(
        default=DEFAULT_CATEGORY, min_length=1, max_length=MAX_CATEGORY_LENGTH
    )
    expression: str = Field(min_length=1, max_length=MAX_FORMULA_LENGTH)
    params: list[FormulaParamIn] = Field(
        default_factory=list[FormulaParamIn], max_length=MAX_FX_PARAMS
    )
    description: Note | None = None
    is_enabled: bool = True


class FormulaUpdateIn(UpdateModel):
    """更新库公式请求模型，未提供的字段保持不变。"""

    NON_NULLABLE = frozenset(  # 不允许置空的字段名
        {"name", "category", "expression", "params", "is_enabled"}
    )

    name: Label | None = None
    category: str | None = Field(
        default=None, min_length=1, max_length=MAX_CATEGORY_LENGTH
    )
    expression: str | None = Field(
        default=None, min_length=1, max_length=MAX_FORMULA_LENGTH
    )
    params: list[FormulaParamIn] | None = Field(
        default=None, max_length=MAX_FX_PARAMS
    )
    description: Note | None = None
    is_enabled: bool | None = None
